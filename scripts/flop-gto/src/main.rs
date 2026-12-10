//! Offline flop solver driver for the Moker "플랍 GTO" quiz.
//!
//!   moker-flop-gto <jobs.json>            solve every job not solved yet (resumable)
//!   moker-flop-gto <jobs.json> --only ID  solve one job (benchmarking), even if already done
//!   moker-flop-gto <jobs.json> --limit N  stop after N new solves
//!
//! Each job is one (scenario, flop). The result is written to `<out_dir>/<scenario>/<flop>.json`
//! (atomically, via a temp file), so a killed run simply resumes at the next missing file.
//! Only a few flop decision nodes are exported; the full tree is never stored.

use postflop_solver::*;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Deserialize, Clone)]
struct Settings {
    flop_bet: String,
    flop_raise: String,
    turn_bet: String,
    turn_raise: String,
    river_bet: String,
    river_raise: String,
    add_allin_threshold: f64,
    force_allin_threshold: f64,
    merging_threshold: f64,
    /// target exploitability in percent of the starting pot
    target_pct: f32,
    max_iters: u32,
    /// use 16-bit compression when the uncompressed tree is bigger than this (MB)
    max_mem_mb: f64,
    /// hard cap for a compressed tree (MB); defaults to max_mem_mb
    #[serde(default)]
    max_mem_compressed_mb: Option<f64>,
    /// minimum aggregate frequency (0..1) of an OOP lead for exporting the IP response node
    lead_min: f32,
}

#[derive(Deserialize, Clone)]
struct Job {
    scenario: String,
    flop: String,
    /// "AA:1,AKs:0.5,..." (weights 0..1)
    oop_range: String,
    ip_range: String,
    pot: i32,
    stack: i32,
    /// chips per big blind (pot / stack are in chips)
    bb: f64,
}

#[derive(Deserialize)]
struct JobFile {
    out_dir: String,
    settings: Settings,
    jobs: Vec<Job>,
}

#[derive(Serialize)]
struct OutAction {
    kind: &'static str,
    /// chips (bet / raise-to amount on this street); 0 for fold / check / call
    amount: i32,
}

#[derive(Serialize)]
struct OutNode {
    id: String,
    history: Vec<usize>,
    player: usize, // 0 = OOP, 1 = IP
    pot: i32,      // pot before the current bet (chips)
    to_call: i32,
    actions: Vec<OutAction>,
    /// weighted (by normalized reach) frequency of each action, 0..1
    agg: Vec<f32>,
    /// per action, per hand of `player` (same order as hands[player]), 0..1, 4 decimals
    strategy: Vec<Vec<f32>>,
    /// reach weight of each hand of `player` at this node (preflop weight x own action probabilities)
    reach: Vec<f32>,
}

#[derive(Serialize)]
struct Out {
    scenario: String,
    flop: String,
    pot: i32,
    stack: i32,
    bb: f64,
    exploitability: f32,
    exploitability_pct: f32,
    iterations: u32,
    seconds: f64,
    mem_mb: f64,
    compressed: bool,
    peak_rss_mb: f64,
    hands: [Vec<String>; 2],
    weights: [Vec<f32>; 2],
    nodes: Vec<OutNode>,
}

fn peak_rss_mb() -> f64 {
    unsafe {
        let mut ru: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_SELF, &mut ru);
        // macOS reports bytes, Linux kilobytes
        if cfg!(target_os = "macos") {
            ru.ru_maxrss as f64 / 1048576.0
        } else {
            ru.ru_maxrss as f64 / 1024.0
        }
    }
}

fn r4(x: f32) -> f32 {
    (x * 10000.0).round() / 10000.0
}

fn action_out(a: &Action) -> OutAction {
    match *a {
        Action::Fold => OutAction { kind: "fold", amount: 0 },
        Action::Check => OutAction { kind: "check", amount: 0 },
        Action::Call => OutAction { kind: "call", amount: 0 },
        Action::Bet(x) => OutAction { kind: "bet", amount: x },
        Action::Raise(x) => OutAction { kind: "raise", amount: x },
        Action::AllIn(x) => OutAction { kind: "allin", amount: x },
        _ => OutAction { kind: "other", amount: 0 },
    }
}

fn export_node(game: &mut PostFlopGame, id: &str, history: &[usize], start_pot: i32) -> OutNode {
    game.apply_history(history);
    let player = game.current_player();
    let actions = game.available_actions();
    let n = game.private_cards(player).len();
    let strat = game.strategy();
    game.cache_normalized_weights();
    let nw = game.normalized_weights(player).to_vec();
    let total: f32 = nw.iter().sum();
    let mut agg = vec![0.0f32; actions.len()];
    for (a, g) in agg.iter_mut().enumerate() {
        let s: f32 = (0..n).map(|i| nw[i] * strat[a * n + i]).sum();
        *g = r4(if total > 0.0 { s / total } else { 0.0 });
    }
    let bets = game.total_bet_amount();
    let pot = start_pot + 2 * bets[0].min(bets[1]);
    let to_call = (bets[0] - bets[1]).abs();
    let node = OutNode {
        id: id.to_string(),
        history: history.to_vec(),
        player,
        pot,
        to_call,
        actions: actions.iter().map(action_out).collect(),
        agg,
        strategy: (0..actions.len())
            .map(|a| strat[a * n..(a + 1) * n].iter().map(|&x| r4(x)).collect())
            .collect(),
        reach: game.weights(player).iter().map(|&x| r4(x)).collect(),
    };
    game.back_to_root();
    node
}

fn solve_job(job: &Job, s: &Settings) -> Result<Out, String> {
    let t0 = Instant::now();
    let card_config = CardConfig {
        range: [job.oop_range.parse()?, job.ip_range.parse()?],
        flop: flop_from_str(&job.flop)?,
        turn: NOT_DEALT,
        river: NOT_DEALT,
    };
    let flop = BetSizeOptions::try_from((s.flop_bet.as_str(), s.flop_raise.as_str()))?;
    let turn = BetSizeOptions::try_from((s.turn_bet.as_str(), s.turn_raise.as_str()))?;
    let river = BetSizeOptions::try_from((s.river_bet.as_str(), s.river_raise.as_str()))?;
    let tree_config = TreeConfig {
        initial_state: BoardState::Flop,
        starting_pot: job.pot,
        effective_stack: job.stack,
        rake_rate: 0.0,
        rake_cap: 0.0,
        flop_bet_sizes: [flop.clone(), flop],
        turn_bet_sizes: [turn.clone(), turn],
        river_bet_sizes: [river.clone(), river],
        turn_donk_sizes: None,
        river_donk_sizes: None,
        add_allin_threshold: s.add_allin_threshold,
        force_allin_threshold: s.force_allin_threshold,
        merging_threshold: s.merging_threshold,
    };
    let tree = ActionTree::new(tree_config)?;
    let mut game = PostFlopGame::with_config(card_config, tree)?;
    let (mem, mem_c) = game.memory_usage();
    let mb = |b: u64| b as f64 / 1048576.0;
    let compressed = mb(mem) > s.max_mem_mb;
    if compressed && mb(mem_c) > s.max_mem_compressed_mb.unwrap_or(s.max_mem_mb) {
        return Err(format!("tree too large: {:.0} MB even compressed", mb(mem_c)));
    }
    game.allocate_memory(compressed);

    let target = job.pot as f32 * s.target_pct / 100.0;
    let mut expl = compute_exploitability(&game);
    let mut iters = 0;
    while iters < s.max_iters && expl > target {
        solve_step(&game, iters);
        iters += 1;
        if iters % 10 == 0 || iters == s.max_iters {
            expl = compute_exploitability(&game);
        }
    }
    finalize(&mut game);

    // ---------------------------------------------------------------- export flop nodes
    let mut nodes = Vec::new();
    let pot = job.pot;
    let root_actions = game.available_actions();
    nodes.push(export_node(&mut game, "a", &[], pot));
    let check = root_actions.iter().position(|a| *a == Action::Check).ok_or("no check at root")?;
    let b = export_node(&mut game, "b", &[check], pot);
    // OOP facing each IP bet after checking
    for (i, a) in b.actions.iter().enumerate() {
        if a.kind == "bet" || a.kind == "allin" {
            let pct = (a.amount as f64 * 100.0 / pot as f64).round() as i32;
            nodes.push(export_node(&mut game, &format!("c{pct}"), &[check, i], pot));
        }
    }
    // IP facing an OOP lead, only where the lead is a real part of the strategy
    let a_node = &nodes[0];
    let mut leads = Vec::new();
    for (i, act) in a_node.actions.iter().enumerate() {
        if (act.kind == "bet" || act.kind == "allin") && a_node.agg[i] >= s.lead_min {
            let pct = (act.amount as f64 * 100.0 / pot as f64).round() as i32;
            leads.push((i, pct));
        }
    }
    nodes.insert(1, b);
    for (i, pct) in leads {
        nodes.push(export_node(&mut game, &format!("d{pct}"), &[i], pot));
    }

    let hands = [
        holes_to_strings(game.private_cards(0))?,
        holes_to_strings(game.private_cards(1))?,
    ];
    game.back_to_root();
    let weights = [
        game.weights(0).iter().map(|&x| r4(x)).collect(),
        game.weights(1).iter().map(|&x| r4(x)).collect(),
    ];
    Ok(Out {
        scenario: job.scenario.clone(),
        flop: job.flop.clone(),
        pot: job.pot,
        stack: job.stack,
        bb: job.bb,
        exploitability: expl,
        exploitability_pct: expl / job.pot as f32 * 100.0,
        iterations: iters,
        seconds: t0.elapsed().as_secs_f64(),
        mem_mb: mb(if compressed { mem_c } else { mem }),
        compressed,
        peak_rss_mb: peak_rss_mb(),
        hands,
        weights,
        nodes,
    })
}

fn now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let t = secs % 86400;
    format!("{:02}:{:02}:{:02}Z", t / 3600, (t / 60) % 60, t % 60)
}

fn out_path(dir: &Path, job: &Job) -> PathBuf {
    dir.join(&job.scenario).join(format!("{}.json", job.flop))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        eprintln!("usage: moker-flop-gto <jobs.json> [--only scenario/flop] [--limit N]");
        std::process::exit(2);
    }
    let mut only: Option<String> = None;
    let mut limit = usize::MAX;
    let mut k = 2;
    while k < args.len() {
        match args[k].as_str() {
            "--only" => { only = args.get(k + 1).cloned(); k += 2; }
            "--limit" => { limit = args.get(k + 1).and_then(|x| x.parse().ok()).unwrap_or(usize::MAX); k += 2; }
            x => { eprintln!("unknown argument {x}"); std::process::exit(2); }
        }
    }
    let text = fs::read_to_string(&args[1]).expect("cannot read job file");
    let jf: JobFile = serde_json::from_str(&text).expect("invalid job file");
    let dir = PathBuf::from(&jf.out_dir);
    let total = jf.jobs.len();
    let done0 = jf.jobs.iter().filter(|j| out_path(&dir, j).exists()).count();
    println!("[{}] {} jobs, {} already done, threads={}", now(), total, done0, rayon_threads());
    let mut solved = 0;
    let mut done = done0;
    for job in &jf.jobs {
        let key = format!("{}/{}", job.scenario, job.flop);
        let path = out_path(&dir, job);
        match &only {
            Some(o) if *o != key => continue,
            None if path.exists() => continue,
            _ => {}
        }
        if solved >= limit { break; }
        fs::create_dir_all(path.parent().unwrap()).expect("mkdir");
        match solve_job(job, &jf.settings) {
            Ok(out) => {
                let tmp = path.with_extension("json.tmp");
                fs::write(&tmp, serde_json::to_vec(&out).unwrap()).expect("write");
                fs::rename(&tmp, &path).expect("rename");
                solved += 1;
                if only.is_none() { done += 1; }
                println!(
                    "[{}] {}/{} {} expl={:.3}% iters={} {:.1}s mem={:.0}MB{} rss={:.0}MB",
                    now(), done, total, key, out.exploitability_pct, out.iterations, out.seconds,
                    out.mem_mb, if out.compressed { " (compressed)" } else { "" }, out.peak_rss_mb
                );
            }
            Err(e) => println!("[{}] FAILED {}: {}", now(), key, e),
        }
        std::io::stdout().flush().ok();
    }
    println!("[{}] finished: {} new solves, {}/{} done", now(), solved, done, total);
}

fn rayon_threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1)
}
