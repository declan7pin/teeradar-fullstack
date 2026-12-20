(() => {
  "use strict";

  const labels = {
    stroke_play: "Stroke Play",
    net_stroke_play: "Net Stroke Play",
    stableford: "Stableford",
    match_play: "Match Play",
    scramble: "Scramble",
    ambrose: "Ambrose",
    best_ball: "Best Ball",
    shamble: "Shamble",
    wolf: "Wolf",
    vegas: "Vegas"
  };

  const teamFormats = [
    "match_play",
    "scramble",
    "ambrose",
    "best_ball",
    "shamble",
    "wolf",
    "vegas"
  ];

  const $ = id => document.getElementById(id);

  const esc = v => String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

  let data = null;

  function label(format) {
    return labels[format] || format;
  }

  // ============================================================
  // INDIVIDUAL GAME STATISTICS
  // ============================================================

  function normaliseIndividual(g) {
    const date = new Date(g.created_at);
    const holesCount = Number(g.holes_count);

    if (
      ![9, 18].includes(holesCount) ||
      !Number.isFinite(date.getTime()) ||
      !Array.isArray(g.holes) ||
      g.holes.length !== holesCount
    ) return null;

    const holes = g.holes.map(h => {
      const shots =
        !h.picked_up &&
        Number.isInteger(h.shots) &&
        h.shots > 0 ? h.shots : null;

      return {
        hole: h.hole,

        par:
          Number.isInteger(h.par) && h.par > 0
            ? h.par : null,

        shots,

        putts:
          shots !== null &&
          Number.isInteger(h.putts) &&
          h.putts >= 0 &&
          h.putts <= shots
            ? h.putts : null
      };
    });

    const played = holes.filter(
      h => h.shots !== null
    );

    if (!played.length) return null;

    const totalShots = played.reduce(
      (sum, h) => sum + h.shots,
      0
    );

    return {
      id: g.id,
      date,
      course: g.course || "Unknown course",
      gameFormat: g.game_format,
      holes,
      holesCount,

      playedHolesCount: played.length,

      isCompleteRound:
        played.length === holesCount,

      totalShots,
      totalScore: totalShots,

      totalPutts:
        played.every(h => h.putts !== null)
          ? played.reduce(
              (sum, h) => sum + h.putts,
              0
            )
          : null,

      totalPar:
        played.every(h => h.par !== null)
          ? played.reduce(
              (sum, h) => sum + h.par,
              0
            )
          : null
    };
  }

  // ============================================================
  // LOAD GAME STATISTICS
  // ============================================================

  async function load(legacyRounds, api) {
    data = null;

    try {
      const result = await api(
        "/api/game-scoring/rounds/stats",
        { cache: "no-store" }
      );

      if (
        !result?.ok ||
        !Array.isArray(result.individual_rounds) ||
        !Array.isArray(result.team_rounds) ||
        !Array.isArray(result.completed_games)
      ) {
        throw new Error("Invalid game stats response");
      }

      data = result;

      const merged = [...legacyRounds];

      const ids = new Set(
        merged.map(r => String(r.id))
      );

      for (const g of result.individual_rounds) {
        const round = normaliseIndividual(g);

        if (round && !ids.has(String(round.id))) {
          merged.push(round);
          ids.add(String(round.id));
        }
      }

      return merged.sort(
        (a, b) =>
          b.date.getTime() - a.date.getTime()
      );

    } catch (err) {
      data = null;

      if (err.status !== 404) {
        console.warn(
          "Game stats unavailable:",
          err
        );
      }

      return legacyRounds;
    }
  }

  // ============================================================
  // DATE AND HOLE FILTERS
  // ============================================================

  function selectGames(
    games,
    matchesHoles,
    inRange,
    range
  ) {
    const selected = games.map(g => ({
      ...g,
      date: new Date(g.created_at),
      holesCount: Number(g.holes_count)
    })).filter(g =>
      Number.isFinite(g.date.getTime()) &&
      matchesHoles(g) &&
      inRange(g, range)
    ).sort((a, b) => b.date - a.date);

    return range === "last5"
      ? selected.slice(0, 5)
      : selected;
  }

  // ============================================================
  // TEAM GAME RESULTS
  // ============================================================

  function compare(
    scores,
    ownKey,
    higherWins
  ) {
    const own = scores[ownKey];
    const values = Object.values(scores);

    if (
      values.length < 2 ||
      !Number.isFinite(own) ||
      !values.every(Number.isFinite)
    ) return null;

    const best = higherWins
      ? Math.max(...values)
      : Math.min(...values);

    if (own !== best) return "Loss";

    return values.filter(v => v === best).length > 1
      ? "Tie"
      : "Win";
  }

  function teamResult(g) {
    const s = g.summary || {};
    const f = g.game_format;

    const team = String(g.my_team_number);
    const player = String(g.my_player_number);

    if (f === "match_play") {
      const m = s.match;

      const outcome =
        !m?.complete
          ? null
          : m.winning_team === null
            ? "Tie"
            : String(m.winning_team) === team
              ? "Win"
              : "Loss";

      return {
        score: m?.status || "—",
        outcome
      };
    }

    if (f === "wolf") {
      const scores = Object.fromEntries(
        Object.entries(s.players || {}).map(
          ([n, p]) => [n, p.points]
        )
      );

      return {
        score: Number.isFinite(scores[player])
          ? scores[player] + " pts"
          : "—",

        outcome: compare(scores, player, true)
      };
    }

    const teams = s.teams || {};
    const own = teams[team] || {};

    const key = f === "ambrose"
      ? (
          g.use_handicap
            ? "net_strokes"
            : "gross_strokes"
        )
      : "score";

    const scores = Object.fromEntries(
      Object.entries(teams).map(
        ([n, t]) => [n, t[key]]
      )
    );

    const suffix =
      f === "vegas"
        ? " pts"
        : f !== "scramble" && g.use_handicap
          ? " net"
          : " gross";

    return {
      score: Number.isFinite(own[key])
        ? own[key] + suffix
        : "—",

      outcome: compare(
        scores,
        team,
        f === "vegas"
      )
    };
  }

  // ============================================================
  // RENDER GAME STATISTICS
  // ============================================================

  function render(
    matchesHoles,
    inRange,
    range
  ) {
    if (!data) return;

    const all = data.completed_games;

    const filtered = selectGames(
      all,
      matchesHoles,
      inRange,
      range
    );

    const count = (games, format) =>
      games.filter(
        g => g.game_format === format
      ).length;

    $("gameCountTotal").textContent =
      all.length + " completed games";

    $("gameCountBody").innerHTML =
      Object.keys(labels).map(f => `
        <tr>
          <td>${esc(label(f))}</td>
          <td>${count(filtered, f)}</td>
          <td>${count(all, f)}</td>
        </tr>
      `).join("");

    $("gameCountRange").textContent =
      range === "last5"
        ? "Selected range: last 5 completed games across all formats."
        : "Selected range uses the date and hole filters.";

    // TEAM RESULTS

    const teamGames = selectGames(
      data.team_rounds,
      matchesHoles,
      inRange,
      range
    );

    const results = teamGames.map(g => ({
      ...g,
      result: teamResult(g)
    }));

    $("teamGameCount").textContent =
      results.length;

    $("teamGameBody").innerHTML =
      teamFormats.map(f => {

        const games = results.filter(
          g => g.game_format === f
        );

        const wins = games.filter(
          g => g.result.outcome === "Win"
        ).length;

        const losses = games.filter(
          g => g.result.outcome === "Loss"
        ).length;

        const ties = games.filter(
          g => g.result.outcome === "Tie"
        ).length;

        return `
          <tr>
            <td>${esc(label(f))}</td>
            <td>${games.length}</td>
            <td>${wins} / ${losses} / ${ties}</td>
          </tr>
        `;
      }).join("");

    // AMBROSE SHOT CONTRIBUTIONS

    let mine = 0;
    let recorded = 0;
    let unrecorded = 0;

    for (const g of teamGames) {
      if (g.game_format !== "ambrose") continue;

      const t =
        g.summary?.teams?.[g.my_team_number];

      if (!t) continue;

      mine += Number(
        t.shot_contributions?.[g.my_player_number]
        || 0
      );

      recorded += Number(
        t.selected_shots_recorded || 0
      );

      unrecorded += Number(
        t.unrecorded_strokes || 0
      );
    }

    $("ambroseMine").textContent = mine;

    $("ambroseShare").textContent =
      recorded
        ? Math.round(100 * mine / recorded) + "%"
        : "—";

    $("ambroseRecorded").textContent =
      recorded;

    $("ambroseUnrecorded").textContent =
      unrecorded;

    // RECENT TEAM GAMES

    $("teamRecent").innerHTML =
      results.length

        ? results.slice(0, 10).map(g => `
          <div class="row">
            <div class="left">

              <div style="font-weight:900">
                ${esc(g.course)}
              </div>

              <div class="mini">
                ${esc(label(g.game_format))} •
                ${g.holesCount} holes •
                ${esc(g.date.toLocaleDateString("en-AU"))}
              </div>

            </div>

            <div class="right">
              ${esc(g.result.score)}

              <div class="mini">
                ${esc(
                  g.result.outcome ||
                  "No match result"
                )}
              </div>
            </div>
          </div>
        `).join("")

        : '<div class="empty">No completed team games in this range.</div>';
  }

  window.TeeRadarGameStats = {
    load,
    render,
    label,
    available: () => data !== null
  };

})();
