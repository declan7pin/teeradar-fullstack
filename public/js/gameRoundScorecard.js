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
    try {
      const data = await request("");

      if (!data?.ok || !Array.isArray(data.rounds)) {
        throw new Error(
          "Unexpected game list response."
        );
      }

      if (!sameAccount()) return false;

      enabled = true;
      panel.hidden = false;
      list.replaceChildren();

      if (!data.rounds.length) {
        list.append(
          el("p", "No game rounds yet.", "muted")
        );
      }

      for (const r of data.rounds) {
        const row = el(
          "div",
          null,
          "trg-box trg-listrow"
        );

        const bar = el("div", null, "trg-bar");
        const text = el("div");

        text.append(
          el(
            "strong",
            names[r.game_format] || r.game_format
          ),
          el(
            "p",
            (r.course || "") +
              " · " + r.holes + " holes",
            "muted"
          )
        );

        bar.append(
          text,
          button(
            r.finished_at ? "View" : "Open",
            () => openRound(r.round_id)
          )
        );

        row.append(bar);
        list.append(row);
      }

      return true;

    } catch (err) {
      if (
        first ||
        err.status === 401 ||
        err.status === 404
      ) {
        enabled = false;
        panel.hidden = true;

      } else {
        setStatus(err.message);
      }

      return false;
    }
  }

  const ready = refreshList(true);

  // ==========================================================
  // OPEN GAME
  // ==========================================================

  async function openRound(id, internal = false) {
    if (
      (!internal && busy) ||
      !protectDraft()
    ) return;

    busy = true;

    const unlock = lockCard();

    setStatus("Loading game…");

    try {
      const data = await request("/" + id);

      if (!data?.ok || !data.round || !data.summary) {
        throw new Error(
          "Unexpected game scorecard response."
        );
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

      render();

      setStatus("");

      card.scrollIntoView({
        behavior: "smooth",
        block: "start"
      });

    } catch (err) {
      setStatus(err.message);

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
    dirty = false;

    render();
    setStatus("");

    card.scrollIntoView({
      behavior: "smooth",
      block: "start"
    });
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
      el("h2", names[format] || format),

      button("Close", () => {
        if (busy || !protectDraft()) return;

        dirty = false;
        round = null;
        card.hidden = true;
        card.replaceChildren();
      })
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

    const del = button(
      "Delete game",
      deleteGame,
      "danger"
    );

    card.append(del);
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

      round = null;
      dirty = false;

      card.hidden = true;
      card.replaceChildren();

      await refreshList();

      setStatus("Game deleted.");

    } catch (err) {
      setStatus(err.message);

    } finally {
      busy = false;
      unlock();
    }
  }

  // ==========================================================
  // START GAME FROM THE EXISTING PREVIEW
  // ==========================================================

  async function offerCreate({
    container,
    payload,
    stillValid
  }) {
    if (
      !await ready ||
      !enabled ||
      !sameAccount() ||
      !stillValid()
    ) return;

    const note = container.lastElementChild;

    if (note?.textContent.includes("Nothing has been saved")) {
      note.textContent =
        "Nothing saved yet. Start game to create the test scorecard.";
    }

    const start = button(
      "Start game",
      async () => {
        if (
          busy ||
          start.disabled ||
          !stillValid() ||
          !protectDraft()
        ) return;

        busy = true;
        start.disabled = true;
        start.textContent = "Creating game…";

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
            throw new Error(
              "Unexpected game creation response."
            );
          }

          start.textContent = "Game created";

          dirty = false;

          await refreshList();

          await openRound(data.round_id, true);

        } catch (err) {
          start.textContent = "Check game list";

          setStatus(
            err.message +
            " Refresh the game list before trying again."
          );

          await refreshList();

        } finally {
          busy = false;
        }
      },
      ""
    );

    container.append(start);
  }

  window.TeeRadarGameScorecard = {
    isEnabled: () => enabled && sameAccount(),
    offerCreate
  };

})();
