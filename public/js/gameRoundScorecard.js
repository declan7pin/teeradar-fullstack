// public/js/gameRoundScorecard.js
// Test account only; separate from the existing scorecard.

(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const form = $("createFormPanel");

  if (
    !form ||
    $("trGameRoundsPanel") ||
    typeof api !== "function" ||
    typeof getToken !== "function"
  ) return;

  const token = getToken();
  if (!token) return;

  const base = "/api/game-scoring/rounds";

  const names = {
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

  const el = (tag, text, cls) => {
    const node = document.createElement(tag);

    if (text != null) node.textContent = text;
    if (cls) node.className = cls;

    return node;
  };

  function button(
    text,
    action,
    variant = "secondary"
  ) {
    const b = el(
      "button",
      text,
      "btn2 " + variant
    );

    b.type = "button";
    b.addEventListener("click", action);

    return b;
  }

  function option(select, value, label) {
    const o = el("option", label);
    o.value = String(value);
    select.append(o);
  }

  // ==========================================================
  // INDEPENDENT GAME PANEL
  // ==========================================================

  const panel = el("section");

  panel.id = "trGameRoundsPanel";
  panel.hidden = true;

  form.insertAdjacentElement("afterend", panel);

  const style = el("style", `
    #trGameRoundsPanel[hidden],
    #trGameRoundsPanel [hidden] {
      display:none !important;
    }

    #trGameRoundsPanel {
      margin:20px 0;
      padding-top:18px;
      border-top:1px solid var(--border,#dce4e7);
      min-width:0;
    }

    #trGameRoundsPanel .trg-bar {
      display:flex;
      justify-content:space-between;
      align-items:center;
      gap:8px;
      flex-wrap:wrap;
    }

    #trGameRoundsPanel .trg-box {
      border:1px solid var(--border,#dce4e7);
      border-radius:14px;
      padding:12px;
      margin:10px 0;
    }

    #trGameRoundsPanel .trg-box h3 {
      margin:0 0 6px;
      font-size:16px;
    }

    #trGameRoundsPanel .trg-btns {
      display:flex;
      flex-wrap:wrap;
      gap:8px;
      margin-top:12px;
    }

    #trGameRoundsPanel .trg-holes {
      display:grid;
      grid-template-columns:repeat(9,minmax(0,1fr));
      gap:4px;
      margin:12px 0;
    }

    #trGameRoundsPanel .trg-holes button {
      min-width:0;
      height:36px;
      padding:0;
      border-radius:8px;
      border:1px solid var(--border,#dce4e7);
      background:transparent;
      color:inherit;
      font-weight:700;
      cursor:pointer;
    }

    #trGameRoundsPanel .trg-holes button[data-saved="true"] {
      background:rgba(0,130,112,.12);
      color:#087d70;
    }

    #trGameRoundsPanel .trg-holes button[aria-current="true"] {
      background:#087d70;
      border-color:#087d70;
      color:white;
    }

    #trGameRoundsPanel .trg-fields {
      display:grid;
      grid-template-columns:1fr 1fr;
      gap:8px;
    }

    #trGameRoundsPanel .trg-fields label {
      margin:0;
    }

    #trGameRoundsPanel .trg-fields input {
      width:100%;
      box-sizing:border-box;
    }

    #trGameRoundsPanel .trg-pickup {
      display:flex;
      gap:8px;
      align-items:center;
      margin-top:8px;
    }

    #trGameRoundsPanel .trg-pickup input {
      width:auto;
    }

    #trGameRoundsPanel .trg-summary {
      display:grid;
      grid-template-columns:repeat(2,minmax(0,1fr));
      gap:6px;
    }

    #trGameRoundsPanel .trg-summary .trg-box {
      margin:0;
    }

    #trGameRoundsPanel button:disabled {
      opacity:.55;
      cursor:not-allowed;
    }

    #trGameRoundsPanel .trg-status {
      min-height:1.2em;
      margin:8px 0;
    }

    #trGameRoundsPanel .trg-listrow {
      overflow-wrap:anywhere;
    }

    #trGameRoundsPanel h2,
    #trGameRoundsPanel p {
      margin:6px 0;
    }
  `);

  document.head.append(style);

  const header = el("div", null, "trg-bar");

  header.append(el("h2", "Game rounds"));

  const refreshButton = button(
    "Refresh",
    () => refreshList()
  );

  header.append(refreshButton);

  const list = el("div");

  const status = el(
    "p",
    "",
    "muted trg-status"
  );

  status.setAttribute("role", "status");

  const card = el("div");
  card.hidden = true;

  panel.append(header, status, list, card);

  let enabled = false;
  let busy = false;
  let dirty = false;

  let round = null;
  let summary = null;
  let holeNumber = 1;

  let entries = [];
  let concession;
  let partner;
  let drives = {};

  const sameAccount = () => getToken() === token;

  function setStatus(text) {
    status.textContent = text || "";

    const inline = $("trGameHoleStatus");

    if (inline) {
      inline.textContent = text || "";
    }
  }

  function lockCard() {
    const controls = Array.from(
      card.querySelectorAll("input, select, button")
    );

    const previous = controls.map(
      control => control.disabled
    );

    controls.forEach(control => {
      control.disabled = true;
    });

    return () => controls.forEach((control, i) => {
      control.disabled = previous[i];
    });
  }

  async function request(path, method = "GET", body) {
    if (!sameAccount()) {
      throw new Error(
        "Your session has changed. Reload My Rounds."
      );
    }

    return api(base + path, {
      method,
      cache: "no-store",

      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body) })
    });
  }

  function protectDraft() {
    return !dirty || confirm(
      "Leave this hole without saving your changes?"
    );
  }

  // ==========================================================
  // GAME ROUND LIST
  // ==========================================================

    async function refreshList(first = false) {
    const serial = ++listSerial;

    try {
      const data = await request("");

      if (!data?.ok || !Array.isArray(data.rounds)) {
        throw new Error("Unexpected game list response.");
      }

      if (serial !== listSerial || !sameAccount()) {
        return false;
      }

      const changed = !enabled;

      enabled = true;
      gameRows = data.rounds;

      if (changed) {
        window.TeeRadarGamePreview?.refreshPlayers?.();
      }

      renderLists();

      return true;

    } catch (err) {
      if (serial !== listSerial) return false;

      if (first || err.status === 401 || err.status === 404) {
        enabled = false;
        gameRows = [];

        document.querySelectorAll(".tr-game-list-item")
          .forEach(n => n.remove());
      }

      return false;
    }
  }

  let gameRows = [];
  let listSerial = 0;

  async function openRound(id, internal = false) {
    if (
      (!internal && busy) ||
      closing ||
      root.classList.contains("round-mode") ||
      !protectDraft()
    ) {
      if (internal) {
        throw new Error("Close the current round first.");
      }

      return;
    }

    busy = true;

    const unlock = lockCard();

    setStatus("Loading game…");

    try {
      const data = await request("/" + id);

      if (!data?.ok || !data.round || !data.summary) {
        throw new Error("Unexpected game scorecard response.");
      }

      round = data.round;
      summary = data.summary;

      const first = round.holes.find(
        h => !h.hole_game_data?.complete
      );

      holeNumber = summary.complete
        ? (
            round.holes.filter(
              h => h.hole_game_data?.complete
            ).at(-1)?.hole_number || 1
          )
        : (first?.hole_number || 1);

      dirty = false;

      mountRound();
      render();

      setStatus("");

    } catch (err) {
      if (isOpen()) {
        await exitGame(true);
      } else {
        round = null;
        summary = null;
      }

      if (internal) throw err;

      alert(err.message);

    } finally {
      busy = false;
      unlock();
    }
  }

  function changeHole(n) {
    if (
      busy ||
      !round ||
      n < 1 ||
      n > round.holes_count ||
      n === holeNumber ||
      !protectDraft()
    ) return;

    holeNumber = n;
    premiumHoleIndex = n - 1;

    dirty = false;

    render();
    paintGps(true);

    setStatus("");
  }

  function physicalHole(n) {
    return (
      round.course_snapshot?.hole_data?.[n - 1]
        ?.course_hole_number ?? n
    );
  }

  function labelScore(value) {
    return value == null ? "—" : String(value);
  }

  function playerName(n) {
    return (
      round.players.find(
        p => p.player_number === n
      )?.player_name || "Player " + n
    );
  }

  // ==========================================================
  // INDIVIDUAL OR TEAM SCORE INPUT
  // ==========================================================

  function addScore(
    parent,
    number,
    name,
    saved,
    pickupAllowed,
    meta = ""
  ) {
    const box = el("div", null, "trg-box");

    box.append(el("h3", name));

    if (meta) {
      box.append(el("p", meta, "muted"));
    }

    const fields = el(
      "div",
      null,
      "trg-fields"
    );

    const makeNumber = (text, value, min, max) => {
      const label = el("label", text);
      const input = el("input");

      input.type = "number";
      input.inputMode = "numeric";
      input.min = String(min);
      input.max = String(max);
      input.step = "1";

      input.value =
        value == null ? "" : String(value);

      label.append(input);
      fields.append(label);

      return input;
    };

    const strokes = makeNumber(
      "Strokes",
      saved?.gross_strokes,
      1,
      99
    );

    const putts = makeNumber(
      "Putts (optional)",
      saved?.putts,
      0,
      99
    );

    box.append(fields);

    let pickup = null;

    if (pickupAllowed) {
      const label = el(
        "label",
        null,
        "trg-pickup"
      );

      pickup = el("input");
      pickup.type = "checkbox";

      pickup.checked =
        saved?.picked_up === true;

      label.append(
        pickup,
        el("span", "Picked up")
      );

      box.append(label);

      const toggle = () => {
        strokes.disabled =
          putts.disabled = pickup.checked;

        if (pickup.checked) {
          strokes.value = "";
          putts.value = "";
        }
      };

      pickup.addEventListener("change", toggle);
      toggle();
    }

    if (saved?.points != null) {
      box.append(
        el(
          "p",
          "Saved points: " + saved.points,
          "muted"
        )
      );

    } else if (saved?.net_strokes != null) {
      box.append(
        el(
          "p",
          "Saved net score: " + saved.net_strokes,
          "muted"
        )
      );

    } else if (saved?.score != null) {
      box.append(
        el(
          "p",
          "Saved score: " + saved.score,
          "muted"
        )
      );
    }

    parent.append(box);

    entries.push({
      number,
      strokes,
      putts,
      pickup
    });
  }

  // ==========================================================
  // LIVE GAME TOTALS
  // ==========================================================

  function renderSummary() {
    const grid = el(
      "div",
      null,
      "trg-summary"
    );

    const format = round.game_format;

    const teamOnly =
      ["scramble", "ambrose"].includes(format);

    if (format === "match_play") {
      const match = summary.match;

      const text = match?.leading_team
        ? "Team " + match.leading_team +
          " · " + match.status
        : match?.status || "All Square";

      card.append(el("div", text, "trg-box"));

      return;
    }

    if (Object.keys(summary.teams || {}).length) {
      for (const team of round.settings_json?.teams || []) {
        const n = team.team_number;

        const row = summary.teams[n] || {};

        const box = el(
          "div",
          null,
          "trg-box"
        );

        box.append(el("strong", "Team " + n));

        const value = format === "ambrose"
          ? "Gross " + labelScore(row.gross_strokes) +
            " · HCP " + labelScore(row.team_handicap) +
            " · Net " + labelScore(row.net_strokes)
          : (
              format === "vegas"
                ? "Penalty points "
                : "Total "
            ) + labelScore(row.score);

        box.append(el("p", value));
        grid.append(box);
      }
    }

    if (!teamOnly) {
      for (const p of round.players) {
        const row =
          summary.players?.[p.player_number] || {};

        const box = el(
          "div",
          null,
          "trg-box"
        );

        box.append(
          el("strong", p.player_name)
        );

        const value =
          format === "stableford" ||
          format === "wolf"

            ? labelScore(row.points) + " points"

            : format === "net_stroke_play"

              ? "Net " + labelScore(row.net_strokes) +
                " · Gross " + labelScore(row.gross_strokes)

              : "Gross " + labelScore(row.gross_strokes);

        box.append(el("p", value));
        grid.append(box);
      }
    }

    card.append(grid);
  }

  // ==========================================================
  // RENDER GAME SCORECARD
  // ==========================================================

  function render() {
    if (!round || !sameAccount()) {
      card.hidden = true;
      return;
    }

    card.hidden = false;
    card.replaceChildren();

    entries = [];
    concession = null;
    partner = null;
    drives = {};

    const format = round.game_format;

    const saved = round.holes.find(
      h => h.hole_number === holeNumber
    );

    const details =
      saved?.hole_game_data?.result;

    const header = el(
      "div",
      null,
      "trg-bar"
    );

        header.append(
      el("h2", names[format] || format)
    );
    card.append(
      header,
      el("strong", round.course)
    );

    card.append(
      el(
        "p",
        summary.holes_played + " of " +
          round.holes_count + " holes scored",
        "muted"
      )
    );

    renderSummary();

    // HOLE NAVIGATION

    const nav = el(
      "div",
      null,
      "trg-holes"
    );

    for (const h of round.holes) {
      const btn = button(
        String(physicalHole(h.hole_number)),
        () => changeHole(h.hole_number),
        ""
      );

      btn.className = "";

      btn.dataset.saved = String(
        h.hole_game_data?.complete === true
      );

      btn.setAttribute(
        "aria-current",
        String(h.hole_number === holeNumber)
      );

      nav.append(btn);
    }

    card.append(nav);

    const par =
      round.course_snapshot.pars[holeNumber - 1];

    const index =
      round.course_snapshot.stroke_indexes[holeNumber - 1];

    card.append(
      el("h2", "Hole " + physicalHole(holeNumber))
    );

    card.append(
      el(
        "p",
        "Par " + par + " · Index " + index,
        "muted"
      )
    );

    // SAVED HOLE RESULT

    if (saved?.hole_game_data?.complete) {
      const resultBox = el(
        "div",
        null,
        "trg-box"
      );

      resultBox.append(
        el("strong", "Saved hole result")
      );

      if (format === "match_play") {
        resultBox.append(
          el(
            "p",
            details?.halved
              ? "Halved"
              : "Team " + details?.winning_team +
                (
                  details?.conceded
                    ? " · Conceded"
                    : " won"
                )
          )
        );

      } else if (format === "wolf") {
        resultBox.append(
          el(
            "p",
            details?.tied
              ? "Tied"
              : details?.winning_side === "wolf"
                ? "Wolf side won"
                : "Opponents won"
          )
        );

      } else {
        for (
          const [n, t] of
          Object.entries(saved.team_scores || {})
        ) {
          const value = format === "vegas"
            ? labelScore(t.vegas_number) +
              " · " + labelScore(t.score) +
              " penalty points"

            : labelScore(t.score);

          const counting =
            t.counting_player_numbers?.length
              ? " · " +
                t.counting_player_numbers
                  .map(playerName).join(", ")

              : "";

          resultBox.append(
            el(
              "p",
              "Team " + n + ": " +
                value + counting
            )
          );
        }

        if (!Object.keys(saved.team_scores || {}).length) {
          resultBox.append(
            el("p", "Scores saved for this hole.")
          );
        }
      }

      card.append(resultBox);
    }

    const edit = el("div");

    const teamOnly =
      ["scramble", "ambrose"].includes(format);

    const teams =
      round.settings_json?.teams || [];

    let scoreArea = edit;

    // MATCH PLAY CONCESSIONS

    if (format === "match_play") {
      const label = el("label", "Hole result");

      concession = el("select");

      option(concession, "", "Enter scores");
      option(concession, 1, "Concede to Team 1");
      option(concession, 2, "Concede to Team 2");

      concession.value = details?.conceded
        ? String(details.winning_team)
        : "";

      label.append(concession);
      edit.append(label);

      scoreArea = el("div");

      edit.append(scoreArea);

      scoreArea.hidden = Boolean(concession.value);

      concession.addEventListener("change", () => {
        scoreArea.hidden = Boolean(concession.value);
      });
    }

    // TEAM OR INDIVIDUAL SCORES

    if (teamOnly) {
      for (const team of teams) {
        const n = team.team_number;

        addScore(
          scoreArea,
          n,
          "Team " + n,
          saved?.team_scores?.[n],
          false,
          team.player_numbers.map(playerName).join(" · ")
        );
      }

    } else {
      for (const p of round.players) {
        const n = p.player_number;

        const meta = [
          p.team_number == null
            ? ""
            : "Team " + p.team_number,

          p.playing_handicap == null
            ? ""
            : "Playing HCP " + p.playing_handicap

        ].filter(Boolean).join(" · ");

        addScore(
          scoreArea,
          n,
          p.player_name,
          saved?.player_game_data?.[n],
          !["net_stroke_play", "vegas"].includes(format),
          meta
        );
      }
    }

    // SHAMBLE SELECTED DRIVES

    if (format === "shamble") {
      for (const team of teams) {
        const n = team.team_number;

        const label = el(
          "label",
          "Team " + n + " selected drive"
        );

        const select = el("select");

        option(select, "", "Select player");

        for (const p of team.player_numbers) {
          option(select, p, playerName(p));
        }

        select.value = String(
          saved?.team_scores?.[n]
            ?.selected_drive_player_number ?? ""
        );

        label.append(select);
        edit.append(label);

        drives[n] = select;
      }
    }

    // WOLF PARTNERSHIP

    if (format === "wolf") {
      const wolf = (holeNumber - 1) % 4 + 1;

      const label = el(
        "label",
        playerName(wolf) + " is the Wolf"
      );

      partner = el("select");

      option(partner, "", "Select partner");
      option(partner, "lone", "Lone Wolf");

      for (const p of round.players) {
        if (p.player_number !== wolf) {
          option(
            partner,
            p.player_number,
            p.player_name
          );
        }
      }

      partner.value = details?.lone_wolf
        ? "lone"
        : String(details?.partner_player_number ?? "");

      label.append(partner);
      edit.append(label);
    }

    const locked =
      Boolean(round.finished_at) ||

      (
        summary.complete &&
        !saved?.hole_game_data?.complete
      );

    if (locked) {
      for (
        const control of
        edit.querySelectorAll("input, select")
      ) {
        control.disabled = true;
      }

    } else {
      edit.addEventListener("input", () => {
        dirty = true;
      });

      edit.addEventListener("change", () => {
        dirty = true;
      });
    }

    card.append(edit);

    // SCORECARD CONTROLS

    const buttons = el(
      "div",
      null,
      "trg-btns"
    );

    const previous = button(
      "Previous",
      () => changeHole(holeNumber - 1)
    );

    previous.disabled = holeNumber <= 1;

    const save = button(
      "Save hole",
      saveHole,
      ""
    );

    save.disabled = locked;

    const next = button(
      "Next",
      () => changeHole(holeNumber + 1)
    );

    next.disabled =
      holeNumber >= round.holes_count;

    buttons.append(previous, save, next);

    card.append(buttons);

    const inline = el(
      "p",
      "",
      "muted trg-status"
    );

    inline.id = "trGameHoleStatus";
    inline.setAttribute("role", "status");

    card.append(inline);

    if (summary.complete) {
      card.append(
        el(
          "p",
          "Scoring complete. Round finalisation is not enabled in this test.",
          "muted"
        )
      );
    }
  }

  // ==========================================================
  // BUILD GAME HOLE SUBMISSION
  // ==========================================================

  function buildSubmission() {
    const format = round.game_format;

    const teamOnly =
      ["scramble", "ambrose"].includes(format);

    if (concession?.value) {
      return {
        conceded_to: Number(concession.value)
      };
    }

    const data = entries.map(e => {
      const number = {
        [teamOnly
          ? "team_number"
          : "player_number"]: e.number
      };

      if (e.pickup?.checked) {
        return {
          ...number,
          picked_up: true
        };
      }

      const strokes = Number(e.strokes.value);

      const putts = e.putts.value === ""
        ? null
        : Number(e.putts.value);

      if (
        !e.strokes.value ||
        !Number.isInteger(strokes) ||
        strokes < 1 ||
        strokes > 99
      ) {
        throw new Error(
          "Enter valid strokes for every player or team."
        );
      }

      if (
        putts !== null &&
        (
          !Number.isInteger(putts) ||
          putts < 0 ||
          putts > strokes
        )
      ) {
        throw new Error(
          "Putts must be between zero and strokes."
        );
      }

      return {
        ...number,
        strokes,
        putts
      };
    });

    const body = {
      [teamOnly
        ? "team_scores"
        : "player_scores"]: data
    };

    if (format === "shamble") {
      body.selected_drives = {};

      for (
        const [team, select] of Object.entries(drives)
      ) {
        if (!select.value) {
          throw new Error(
            "Select the drive for every team."
          );
        }

        body.selected_drives[team] =
          Number(select.value);
      }
    }

    if (format === "wolf") {
      if (!partner?.value) {
        throw new Error(
          "Select a partner or Lone Wolf."
        );
      }

      body.partner_player_number =
        partner.value === "lone"
          ? null
          : Number(partner.value);
    }

    return body;
  }

  // ==========================================================
  // SAVE GAME HOLE
  // ==========================================================

  async function saveHole() {
    if (
      busy ||
      !round ||
      round.finished_at
    ) return;

    let body;

    try {
      body = buildSubmission();

    } catch (err) {
      setStatus(err.message);
      return;
    }

    busy = true;

    const unlock = lockCard();

    const id = round.round_id;
    const n = holeNumber;

    setStatus(
      "Saving hole " + physicalHole(n) + "…"
    );

    try {
      const data = await request(
        "/" + id + "/holes/" + n,
        "PUT",
        body
      );

      if (!data?.ok || !data.hole || !data.summary) {
        throw new Error(
          "Unexpected saved score response."
        );
      }

      round.holes = round.holes.map(
        h => h.hole_number === n
          ? data.hole
          : h
      );

      summary = data.summary;

      dirty = false;

      render();

      setStatus(
        "Hole " + physicalHole(n) + " saved."
      );

    } catch (err) {
      setStatus(err.message);

    } finally {
      busy = false;
      unlock();
    }
  }

  // ==========================================================
  // DELETE GAME
  // ==========================================================

    async function deleteGame() {
    if (
      busy ||
      !round ||
      !confirm("Delete this game and all its scores?")
    ) return;

    busy = true;

    const unlock = lockCard();

    try {
      const data = await request(
        "/" + round.round_id,
        "DELETE"
      );

      if (!data?.ok || data.deleted !== 1) {
        throw new Error("Game was not deleted.");
      }

      await exitGame(true);

      setToast(leftToast, "Game deleted.", true);

    } catch (err) {
      alert(err.message);

    } finally {
      busy = false;
      unlock();
    }
  }

  // ==========================================================
  // EXISTING FULL-SCREEN GPS INTEGRATION
  // ==========================================================

  const root = document.documentElement;

  const grid = document.querySelector(
    "#premiumWrap .premGrid"
  );

  const tableWrap = $("tableWrap");

  if (!grid || !tableWrap) return;

  const gameTable = el("div");

  gameTable.id = "trGameTable";

  tableWrap.append(gameTable);

  card.id = "trGameHoleEditor";

  grid.append(card);

  // Move the game scoring styles into the existing overlay.

  style.textContent = style.textContent.replaceAll(
    "#trGameRoundsPanel ",
    "#trGameHoleEditor "
  );

  style.textContent += `
    #trGameRoundsPanel {
      display:none !important;
    }

    #trGameTable {
      display:none;
    }

    html.tr-game-round #trGameTable {
      display:block;
    }

    html.tr-game-round #scoreTable,
    html.tr-game-round #totalsGrid,
    html.tr-game-round #playScorePlayerName,
    html.tr-game-round #premiumWrap .premGrid > .premPanel {
      display:none !important;
    }

    #trGameHoleEditor input,
    #trGameHoleEditor select {
      font-size:16px;
    }

    #trGameTable table {
      width:100%;
      border-collapse:collapse;
    }

    #trGameTable th,
    #trGameTable td {
      padding:8px 4px;
      text-align:center;
      border-bottom:1px solid #dce4e7;
      overflow-wrap:anywhere;
      font-size:12px;
    }

    #trGameTable th:first-child,
    #trGameTable td:first-child {
      text-align:left;
    }

    html.tr-game-round #playRoundScore {
      font-size:17px !important;
    }

    html.tr-game-round #gpsMapTrackShotBtn,
    html.tr-game-round #gpsMapBallOnGreenBtn,
    html.tr-game-round #gpsMapAdminGreenBtn,
    html.tr-game-round #gpsMapAdminTeeBtn {
      opacity:.55;
      pointer-events:none !important;
    }
  `;

  let gpsLoad = null;
  let closing = false;

  const disabledControls = new Map();

  const isOpen = () =>
    !!round && root.classList.contains("tr-game-round");

  // ==========================================================
  // GAME SCORE ON THE EXISTING GPS MAP
  // ==========================================================

  function roundLabel() {
    if (!round || !summary) return "—";

    const p = round.players[0];

    const player =
      summary.players?.[p.player_number] || {};

    const team =
      summary.teams?.[p.team_number] || {};

    switch (round.game_format) {
      case "stableford":
      case "wolf":
        return (player.points ?? 0) + " pts";

      case "net_stroke_play": {
        const par = round.holes.reduce(
          (total, h, i) =>
            Number.isInteger(
              h.player_game_data?.[p.player_number]?.net_strokes
            )
              ? total + (
                  p.settings_json?.course_snapshot?.pars?.[i] ??
                  round.course_snapshot.pars[i]
                )
              : total,
          0
        );

        return player.net_strokes == null
          ? "—"
          : formatToParOnly(player.net_strokes - par);
      }

      case "match_play": {
        const m = summary.match;

        if (m?.complete) {
          return m.winning_team == null
            ? "AS"
            : (
                m.winning_team === p.team_number
                  ? "Won "
                  : "Lost "
              ) + m.status;
        }

        return !m?.leading_team
          ? "AS"
          : m.lead + (
              m.leading_team === p.team_number
                ? " UP"
                : " DOWN"
            );
      }

      case "ambrose":
        return team.net_strokes == null
          ? (
              team.gross_strokes == null
                ? "—"
                : team.gross_strokes + " gross"
            )
          : team.net_strokes + " net";

      case "vegas":
        return team.score == null
          ? "—"
          : team.score + " pts";

      default:
        return team.score == null
          ? "—"
          : String(team.score);
    }
  }

  function updateMapScore() {
    if (!isOpen()) return;

    $("playHoleNumber").textContent =
      physicalHole(holeNumber) +
      " (" + holeNumber + "/" + round.holes_count + ")";

    $("playHolePar").textContent = String(
      round.course_snapshot.pars[holeNumber - 1] ?? "—"
    );

    $("playRoundScore").textContent = roundLabel();

    $("playRoundScore").previousElementSibling.textContent =
      round.game_format === "stableford"
        ? "STABLEFORD"
        : round.game_format === "net_stroke_play"
          ? "NET SCORE"
          : round.game_format === "match_play"
            ? "MATCH PLAY"
            : ["wolf", "vegas"].includes(round.game_format)
              ? "POINTS"
              : "TEAM SCORE";
  }

  // ==========================================================
  // GAME-SPECIFIC FULL SCORECARD
  // ==========================================================

  function table() {
    gameTable.replaceChildren();

    const format = round.game_format;

    const teamOnly =
      ["scramble", "ambrose"].includes(format);

    const teams =
      round.settings_json?.teams || [];

    const columns = [
      ...(
        !teamOnly
          ? round.players.map(p => ({
              name: p.player_name,
              number: p.player_number,
              player: true
            }))
          : []
      ),

      ...teams.map(t => ({
        name: "Team " + t.team_number,
        number: t.team_number
      }))
    ];

    const t = el("table");
    const head = el("thead");
    const row = el("tr");

    [
      "Hole",
      "Par",
      "Idx",
      ...columns.map(c => c.name)
    ].forEach(v => row.append(el("th", v)));

    head.append(row);
    t.append(head);

    const body = el("tbody");

    for (const h of round.holes) {
      const n = h.hole_number;
      const r = el("tr");

      [
        physicalHole(n),
        round.course_snapshot.pars[n - 1],
        round.course_snapshot.stroke_indexes[n - 1]
      ].forEach(
        v => r.append(el("td", labelScore(v)))
      );

      for (const c of columns) {
        const v = c.player
          ? h.player_game_data?.[c.number]
          : h.team_scores?.[c.number];

        let value = "—";

        if (h.hole_game_data?.complete) {
          if (format === "match_play" && !c.player) {
            const m = h.hole_game_data.result;

            value = m?.halved
              ? "½"
              : m?.winning_team === c.number
                ? "W"
                : "L";

          } else if (c.player && v?.picked_up) {
            value = format === "stableford"
              ? "PU / 0"
              : "PU";

          } else if (v) {
            const gross = v.gross_strokes;
            const net = v.net_strokes;

            value = c.player
              ? ["stableford", "wolf"].includes(format)
                ? labelScore(gross) + " / " + labelScore(v.points)
                : net != null
                  ? labelScore(gross) + " / " + net
                  : labelScore(gross)
              : labelScore(v.score);
          }
        }

        r.append(el("td", value));
      }

      body.append(r);
    }

    t.append(body);
    gameTable.append(t);

    const note =
      format === "stableford" || format === "wolf"
        ? "Player columns: strokes / points"
        : round.use_handicap && !teamOnly
          ? "Player columns: gross / net where available"
          : "";

    if (note) {
      gameTable.append(el("p", note, "muted"));
    }

    const total = el("div");

    for (const p of round.players) {
      if (teamOnly) break;

      const s =
        summary.players?.[p.player_number] || {};

      total.append(
        el(
          "p",
          p.player_name + ": " +
          (
            ["stableford", "wolf"].includes(format)
              ? (s.points ?? 0) + " pts"
              : "Gross " + labelScore(s.gross_strokes) +
                (
                  round.use_handicap
                    ? " · Net " + labelScore(s.net_strokes)
                    : ""
                )
          )
        )
      );
    }

    for (const team of teams) {
      const s =
        summary.teams?.[team.team_number] || {};

      total.append(
        el(
          "p",
          "Team " + team.team_number + ": " +
          (
            format === "match_play"
              ? (
                  team.team_number === 1
                    ? summary.match?.team1_holes_won ?? 0
                    : summary.match?.team2_holes_won ?? 0
                ) + " holes won"

              : format === "ambrose"
                ? "Gross " + labelScore(s.gross_strokes) +
                  " · HCP " + labelScore(s.team_handicap) +
                  " · Net " + labelScore(s.net_strokes)

                : labelScore(s.score)
          )
        )
      );
    }

    gameTable.append(total);
  }

  // ==========================================================
  // REUSE EXISTING GPS FUNCTIONS
  // ==========================================================

  function paintGps(force = false) {
    if (!isOpen()) return;

    updateMapScore();

    if (gpsEnabled) {
      updateGpsDistances();
      updateGpsMapPosition();
    } else {
      ensureGpsMap();
    }

    updateGpsGreenMarker();
    focusGpsMapOnCurrentHole(force);
  }

  function mountRound() {
    stopLiveScoreSync();

    root.classList.add("tr-game-round");

    currentRoundId = round.round_id;

    currentRound = {
      id: round.round_id,
      course: round.course,
      state: round.state,
      layout: round.layout,
      holes: round.holes_count,
      players_count: round.players.length,
      player_names: round.players.map(p => p.player_name),
      game_course_snapshot: round.course_snapshot
    };

    premiumHoleIndex = holeNumber - 1;
    premiumPlayerIndex = 0;
    premiumShowingTable = false;

    currentPremiumPars =
      round.course_snapshot.pars;

    currentPremiumDistances = null;

    currentPremiumTeeName =
      round.course_snapshot.tee_name || "";

    providerGpsCourseId = null;
    providerGpsGreens = [];
    providerGpsLoadedForRoundId = null;

    greenAdminCorrections = new Map();
    teeAdminSavedPoints = [];

    gpsTrackedShotsLayer?.clearLayers();

    if (typeof greenAdminCancelEditing === "function") {
      greenAdminCancelEditing();
    }

    if (typeof teeAdminEditing !== "undefined") {
      teeAdminEditing = false;
    }

    if (typeof teeAdminClearPreview === "function") {
      teeAdminClearPreview();
    }

    [
      "gpsFrontDistance",
      "gpsMiddleDistance",
      "gpsBackDistance"
    ].forEach(id => {
      $(id).textContent = "—";
    });

    scorecardEmpty.style.display = "none";
    scorecardWrap.style.display = "block";

    grid.classList.remove("playScoreOpen");

    setLeftPanelsVisibility(false);
    setPremiumVisible(true);

    enterRoundMode();

    // Prevent unsupported legacy writes during game testing.

    document.querySelectorAll(
      "#gpsMapTrackShotBtn, " +
      "#gpsMapBallOnGreenBtn, " +
      "#trackShotBtn, " +
      "#trackShotBallOnGreen, " +
      "#gpsMapAdminGreenBtn, " +
      "#gpsMapAdminTeeBtn, " +
      "#teeEditToggle, " +
      "#teeSaveBtn, " +
      "#teeDeleteBtn"
    ).forEach(b => {
      disabledControls.set(b, {
        disabled: b.disabled,
        title: b.getAttribute("title")
      });

      b.disabled = true;
      b.title = "Not available for test game rounds yet";
    });

    paintGps(true);

    gpsLoad = Promise.resolve(
      loadProviderGpsForCurrentRound()
    )
      .catch(err => {
        console.warn("Game GPS load failed:", err);
      })
      .finally(() => {
        gpsLoad = null;
      });
  }

  // Refresh both the existing map score and game scorecard.

  const renderEditor = render;

  render = function () {
    renderEditor();

    if (!isOpen()) return;

    updateMapScore();
    table();
  };

  // ==========================================================
  // EXIT BACK TO MY ROUNDS
  // ==========================================================

  async function exitGame(force = false) {
    if (
      (!force && busy) ||
      closing ||
      (!force && !protectDraft())
    ) return;

    closing = true;

    try {
      if (gpsLoad) {
        await gpsLoad.catch(() => {});
      }

      dirty = false;
      round = null;
      summary = null;

      premiumShowingTable = false;

      grid.classList.remove("playScoreOpen");

      card.hidden = true;
      card.replaceChildren();

      gameTable.replaceChildren();

      tableWrap.classList.add("hidden");

      $("playRoundScore")
        .previousElementSibling
        .textContent = "ROUND SCORE";

      for (const [b, previous] of disabledControls) {
        b.disabled = previous.disabled;

        if (previous.title == null) {
          b.removeAttribute("title");
        } else {
          b.setAttribute("title", previous.title);
        }
      }

      disabledControls.clear();

      root.classList.remove("tr-game-round");

      await exitRoundMode();

      scorecardWrap.style.display = "none";
      scorecardEmpty.style.display = "block";

      setLeftPanelsVisibility(true);

      await refreshList();

    } finally {
      closing = false;
    }
  }

  // ==========================================================
  // EXISTING GPS ROUND MENU
  // ==========================================================

  function showScorecard() {
    grid.classList.remove("playScoreOpen");

    table();

    premiumShowingTable = true;

    setPremiumVisible(true);

    tableWrap.scrollTop = 0;
  }

  function menu(action) {
    if (!isOpen()) return false;

    if (busy || closing) return true;

    switch (action) {
      case "score":
        premiumShowingTable = false;
        setPremiumVisible(true);

        grid.classList.toggle("playScoreOpen");
        break;

      case "scorecard":
        showScorecard();
        break;

      case "exit":
        void exitGame();
        break;

      case "delete":
        void deleteGame();
        break;

      case "save":
        premiumShowingTable = false;
        setPremiumVisible(true);

        grid.classList.add("playScoreOpen");

        setStatus(
          "Save your hole scores here. " +
          "Round finalisation is not enabled yet."
        );

        break;
    }

    return true;
  }

  // ==========================================================
  // EXISTING ACTIVE AND RECENT ROUND LISTS
  // ==========================================================

  function renderLists() {
    if (!enabled || !sameAccount()) return;

    const active = activeRoundList;
    const recent = roundsListEl;

    document.querySelectorAll(".tr-game-list-item")
      .forEach(n => n.remove());

    const courseQ = String(
      roundCourseFilter?.value || ""
    ).trim().toLowerCase();

    const dateQ = String(
      roundDateFilter?.value || ""
    ).trim();

    for (const r of gameRows) {
      const finished = Boolean(r.finished_at);

      if (
        finished &&
        (
          (
            courseQ &&
            !(r.course + " " + (r.layout || ""))
              .toLowerCase().includes(courseQ)
          ) ||
          (
            dateQ &&
            dateOnlyFromRound(r) !== dateQ
          )
        )
      ) continue;

      const item = el(
        "div",
        null,
        (
          finished
            ? "roundItem"
            : "activeRoundCard"
        ) + " tr-game-list-item"
      );

      item.append(
        el("strong", r.course || "Golf round"),

        el(
          "p",
          names[r.game_format] +
            " · " + r.holes + " holes",
          "muted"
        ),

        button(
          finished
            ? "View scorecard"
            : "Open scorecard & GPS",

          () => openRound(r.round_id)
        )
      );

      (finished ? recent : active).append(item);
    }

    activeRoundSection.style.display =
      active.children.length ? "block" : "none";

    roundsEmptyEl.style.display =
      recent.children.length ? "none" : "block";
  }

  // ==========================================================
  // CREATE GAME USING THE EXISTING GAME API
  // ==========================================================

  async function create(payload, stillValid) {
    await ready;

    if (
      !enabled ||
      !sameAccount() ||
      !stillValid()
    ) return false;

    if (
      busy ||
      closing ||
      root.classList.contains("round-mode")
    ) {
      throw new Error(
        "A round is already open or being created."
      );
    }

    busy = true;

    try {
      const data = await request(
        "",
        "POST",
        payload
      );

      if (
        !data?.ok ||
        !Number.isSafeInteger(data.round_id) ||
        data.round_id <= 0
      ) {
        throw new Error("Unexpected creation response.");
      }

      await refreshList();

      try {
        await openRound(data.round_id, true);

      } catch (err) {
        throw new Error(
          "Round created. Open it from Active Rounds: " +
          err.message
        );
      }

      return true;

    } catch (err) {
      await refreshList();
      throw err;

    } finally {
      busy = false;
    }
  }

  // Temporary compatibility with the existing preview button.
  // This remains until gameSetupPreview.js has been updated.

  async function offerCreate({
    container,
    payload,
    stillValid
  }) {
    await ready;

    if (
      !enabled ||
      !sameAccount() ||
      !stillValid()
    ) return;

    const note = container.lastElementChild;

    if (note?.textContent.includes("Nothing has been saved")) {
      note.textContent =
        "Nothing saved yet. Start game to create the test round.";
    }

    const start = button(
      "Start game",

      async () => {
        if (
          start.disabled ||
          busy ||
          !stillValid()
        ) return;

        start.disabled = true;
        start.textContent = "Creating game…";

        try {
          const created = await create(
            payload,
            stillValid
          );

          start.textContent = created
            ? "Game created"
            : "Setup changed";

        } catch (err) {
          start.textContent = "Check Active Rounds";

          container.append(
            el("p", err.message, "muted")
          );
        }
      },

      ""
    );

    container.append(start);
  }

  // ==========================================================
  // PUBLIC GAME SCREEN INTEGRATION
  // ==========================================================

  window.TeeRadarGameScorecard = {
    isEnabled: () => enabled && sameAccount(),

    offerCreate,

    isOpen,

    create,

    refreshList,

    renderLists,

    menu,

    exitGame,

    physicalHole,

    jump(n) {
      if (!isOpen()) return false;

      changeHole(n);

      closePlayHoleSelector();

      return true;
    },

    refreshGps: paintGps
  };

  const ready = refreshList(true);

})();
