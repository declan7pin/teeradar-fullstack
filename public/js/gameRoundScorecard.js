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

    function addScore(parent, number, name, saved, pickupAllowed, meta = "") {
    const box = el("div", null, "trg-entry");
    const fields = el("div", null, "trg-fields");

    function picker(title, value, min) {
      const row = el("div", null, "premRow");
      const label = el("label", title);
      const wrap = el("div", null, "premBtns");
      const select = el("select");

      select.setAttribute("aria-label", title);

      option(select, "", min === 0 ? "—" : "Select");

      for (let i = min; i <= 99; i++) {
        option(
          select,
          i,
          i === 0 ? "0 (Chipped in)" : String(i)
        );
      }

      select.value = value == null ? "" : String(value);

      wrap.append(select);
      row.append(label, wrap);
      fields.append(row);

      return select;
    }

    const strokes = picker(
      "Strokes",
      saved?.gross_strokes,
      1
    );

    const putts = picker(
      "Putts (optional)",
      saved?.putts,
      0
    );

    box.append(fields);

    let pickup = null;

    if (pickupAllowed) {
      const label = el("label", null, "trg-pickup");

      pickup = el("input");
      pickup.type = "checkbox";
      pickup.checked = saved?.picked_up === true;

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

    const result =
      saved?.points != null
        ? "Saved: " + saved.points + " pts"
        : saved?.net_strokes != null
          ? "Saved net: " + saved.net_strokes
          : "";

    if (result) {
      box.append(
        el("p", result, "trg-saved")
      );
    }

    parent.append(box);

    entries.push({
      number,
      name,
      meta,
      box,
      strokes,
      putts,
      pickup
    });
  }

  // ==========================================================
  // COMPACT PLAYER-BY-PLAYER GAME EDITOR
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

    const details = saved?.hole_game_data?.result;
    const teams = round.settings_json?.teams || [];

    const teamOnly =
      ["scramble", "ambrose"].includes(format);

    const locked =
      Boolean(round.finished_at) ||
      (
        summary.complete &&
        !saved?.hole_game_data?.complete
      );

    const heading = el(
      "div",
      null,
      "trg-editor-heading"
    );

    const title = el("h2");
    const meta = el("p", "", "muted");

    heading.append(title, meta);
    card.append(heading);

    const edit = el("div", null, "premPanel");
    const extras = el("div", null, "trg-extras");
    const scoreArea = el("div");

    edit.append(scoreArea, extras);

    function choice(
      labelText,
      options,
      value,
      parent = extras
    ) {
      const label = el("label", labelText);
      const select = el("select");

      for (const [v, labelText] of options) {
        option(select, v, labelText);
      }

      select.value = String(value ?? "");

      label.append(select);
      parent.append(label);

      return select;
    }

    // MATCH PLAY CONCESSIONS

    if (format === "match_play") {
      const choices = el(
        "div",
        null,
        "trg-extras"
      );

      edit.replaceChildren(
        choices,
        scoreArea,
        extras
      );

      concession = choice(
        "Hole result",
        [
          ["", "Enter scores"],
          [1, "Concede to Team 1"],
          [2, "Concede to Team 2"]
        ],
        details?.conceded
          ? details.winning_team
          : "",
        choices
      );
    }

    function holeMeta(snapshot) {
      return (
        "Hole " + physicalHole(holeNumber) +
        " · Par " +
          labelScore(snapshot.pars?.[holeNumber - 1]) +
        " · SI " +
          labelScore(
            snapshot.stroke_indexes?.[holeNumber - 1]
          )
      );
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
          [
            holeMeta(round.course_snapshot),

            team.player_numbers
              .map(playerName)
              .join(" · "),

            team.team_handicap != null &&
              format === "ambrose"
                ? "HCP " + team.team_handicap
                : ""

          ].filter(Boolean).join(" · ")
        );
      }

    } else {
      for (const p of round.players) {
        const n = p.player_number;

        const hcp =
          format === "match_play"
            ? p.settings_json?.match_play_handicap
            : p.playing_handicap;

        addScore(
          scoreArea,
          n,
          "P" + n + " • " + p.player_name,
          saved?.player_game_data?.[n],
          !["net_stroke_play", "vegas"].includes(format),

          [
            holeMeta(
              p.settings_json?.course_snapshot ||
              round.course_snapshot
            ),

            p.team_number != null
              ? "Team " + p.team_number
              : "",

            round.use_handicap && hcp != null
              ? "HCP " + hcp
              : ""

          ].filter(Boolean).join(" · ")
        );
      }
    }

    // SHAMBLE SELECTED DRIVES

    if (format === "shamble") {
      for (const team of teams) {
        const n = team.team_number;

        drives[n] = choice(
          "Team " + n + " selected drive",

          [
            ["", "Select player"],

            ...team.player_numbers.map(
              p => [p, playerName(p)]
            )
          ],

          saved?.team_scores?.[n]
            ?.selected_drive_player_number
        );
      }
    }

        // WOLF PARTNERSHIP — same draft as the GPS selection.

    if (format === "wolf") {
      partner = choice(
        playerName(wolfNumber()) + " is the Wolf",
        wolfOptions(),
        holeChoices().wolf
      );

      partner.addEventListener("change", () => {
        setWolfChoice(partner.value);
      });
    }

    const nav = el("div", null, "premNav");
    const note = el("p", "", "premMiniNote");

    const inline = el(
      "p",
      "",
      "muted trg-status"
    );

    inline.id = "trGameHoleStatus";
    inline.setAttribute("role", "status");

    let active = 0;

    function validEntry(e) {
      if (e.pickup?.checked) return true;

      const strokes = Number(e.strokes.value);

      const putts =
        e.putts.value === ""
          ? null
          : Number(e.putts.value);

      return (
        !!e.strokes.value &&
        Number.isInteger(strokes) &&
        strokes >= 1 &&
        strokes <= 99 &&
        (
          putts === null ||
          (
            Number.isInteger(putts) &&
            putts >= 0 &&
            putts <= strokes
          )
        )
      );
    }

    const prev = button(
      "← Prev hole",
      () => {
        if (busy) return;

        if (active > 0 && !concession?.value) {
          show(active - 1);
        } else {
          changeHole(holeNumber - 1);
        }
      }
    );

    const next = button(
      "Next player →",
      async () => {
        if (busy) return;

        if (concession?.value) {
          if (locked) {
            changeHole(holeNumber + 1);
          } else {
            await saveHole();
          }

          return;
        }

        if (!locked && !validEntry(entries[active])) {
          setStatus(
            "Select strokes and valid putts, or mark picked up."
          );

          return;
        }

        if (active < entries.length - 1) {
          show(active + 1);

        } else if (locked) {
          changeHole(holeNumber + 1);

        } else {
          const invalid = entries.findIndex(
            e => !validEntry(e)
          );

          if (invalid >= 0) {
            show(invalid);

            setStatus(
              "Complete this score before saving."
            );

            return;
          }

          await saveHole();
        }
      },
      ""
    );

    function show(i) {
      active = i;

      const conceded = Boolean(concession?.value);

      const last =
        conceded ||
        active === entries.length - 1;

      const entry = entries[active];

      scoreArea.hidden = conceded;

      entries.forEach((e, j) => {
        e.box.hidden = j !== active;
      });

            extras.hidden = conceded ||
        (format === "wolf" ? active !== 0 : !last);

      title.textContent = conceded
        ? "Match Play"
        : entry?.name || names[format];

      meta.textContent = conceded
        ? holeMeta(round.course_snapshot)
        : entry?.meta || "";

      prev.textContent =
        active > 0 && !conceded
          ? "← Prev " + (teamOnly ? "team" : "player")
          : "← Prev hole";

      prev.disabled =
        (active === 0 || conceded) &&
        holeNumber <= 1;

      next.textContent =
  !last
    ? "Next " + (teamOnly ? "team" : "player") + " →"
    : locked
      ? "Next hole →"
      : summary.complete ||
          round.holes.every(
            h => h.hole_number === holeNumber ||
              h.hole_game_data?.complete === true
          )
        ? "Save round"
        : holeNumber === round.holes_count
          ? "Save hole"
          : "Save & next →";

      next.disabled =
        locked &&
        last &&
        holeNumber >= round.holes_count;

      note.textContent =
        (names[format] || format) +
        (
          locked
            ? " · Read only"
            : !last
              ? " · " + (active + 1) + " of " + entries.length
              : " · Save all scores for this hole"
        );

      setStatus("");
    }

    if (concession) {
      concession.addEventListener(
        "change",
        () => show(0)
      );
    }

    if (locked) {
      edit.querySelectorAll("input, select").forEach(c => {
        c.disabled = true;
      });

    } else {
      edit.addEventListener("input", () => {
        dirty = true;
      });

      edit.addEventListener("change", () => {
        dirty = true;
      });
    }

    nav.append(prev, next);

    if (
      saved?.hole_game_data?.complete &&
      format === "match_play"
    ) {
      edit.append(
        el(
          "p",
          details?.halved
            ? "Saved: Halved"
            : "Saved: Team " + details?.winning_team +
              " won" +
              (details?.conceded ? " (conceded)" : ""),
          "trg-saved"
        )
      );
    }

    edit.append(nav, note, inline);
    card.append(edit);

    show(0);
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

            const shots = format === "ambrose"
        ? holeChoices().shots[e.number] || []
        : null;

      if (shots && shots.length > strokes) {
        throw new Error(
          "Team " + e.number + " has " +
          shots.length +
          " shot entries but only " +
          strokes +
          " strokes. Correct the selections or score."
        );
      }

      return {
        ...number,
        strokes,
        putts,

        ...(shots
          ? { selected_shots: shots.slice() }
          : {})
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
      const selected = holeChoices().wolf;

      if (!selected) {
        throw new Error(
          "Select a Wolf partner or Lone Wolf."
        );
      }

      body.partner_player_number =
        selected === "lone"
          ? null
          : Number(selected);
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
      body = {
  ...buildSubmission(),

  expected_revision: revision(
    round.holes.find(
      h => h.hole_number === holeNumber
    )?.updated_at
  )
};

    } catch (err) {
      setStatus(err.message);
      return;
    }

    busy = true;

    const unlock = lockCard();

    const id = round.round_id;
const n = holeNumber;
let finishAfterSave = false;
let reloadAfterConflict = false;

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

      if (
        ["wolf", "ambrose"].includes(round.game_format)
      ) {
        clearHoleChoices(n);
        closeHoleActions();
        actionScreenKey = "";
      }

      dirty = false;

      if (
        !summary.complete &&
        n < round.holes_count
      ) {
        holeNumber = n + 1;
        premiumHoleIndex = holeNumber - 1;
      }

      render();
      paintGps(true);

      setStatus(
  "Hole " + physicalHole(n) + " saved."
);

finishAfterSave = summary.complete === true;

} catch (err) {

  setStatus(err.message);

  if (
    err.status === 409 &&
    confirm(
      "Scores changed on another device. " +
      "Reload saved scores and discard unsaved " +
      "score entries for this hole?"
    )
  ) {

    dirty = false;

    reloadAfterConflict = true;
  }

} finally {

  busy = false;

  unlock();
}

if (reloadAfterConflict) {
  await refreshWatchScores();
}

if (finishAfterSave) {
  await finishGame();
}
}

  async function finishGame() {
  if (
    busy ||
    closing ||
    !round ||
    !sameAccount()
  ) return;

  if (round.finished_at) {
    showScorecard();
    return;
  }

  if (dirty) {
    alert(
      "Save the current hole before finishing the round."
    );
    return;
  }

  if (!summary?.complete) {
    alert(
      "This game is not complete yet. " +
      "Save each required hole, or exit to resume later."
    );
    return;
  }

  // Protect unsaved Wolf and Ambrose selections.

  if (
    ["wolf", "ambrose"].includes(round.game_format)
  ) {
    for (const h of round.holes) {
      const key = actionKey(h.hole_number);

      let draft = actionDrafts.get(key);

      if (!draft) {
        try {
          draft = JSON.parse(
            localStorage.getItem(key) || "null"
          );
        } catch {}
      }

      if (
        draft &&
revision(draft.revision) === choiceRevision(h)
      ) {
        alert(
          "Save hole " +
          physicalHole(h.hole_number) +
          " before finishing. It has unsaved game selections."
        );

        return;
      }
    }
  }

  if (
    !confirm(
      "Finish this game? Saved scores will become read only."
    )
  ) return;

  busy = true;

  const unlock = lockCard();

  try {
    const data = await request(
      "/" + round.round_id + "/finish",
      "POST"
    );

    if (
      !data?.ok ||
      !data.round?.finished_at ||
      !data.summary
    ) {
      throw new Error(
        "Unexpected finish response."
      );
    }

   round.finished_at = data.round.finished_at;

summary = data.summary;

dirty = false;

// Immediately update the saved game in the round list.

const savedRow = {
  ...round,
  holes: round.holes_count,
  finished_at: data.round.finished_at
};

gameRows = [
  savedRow,
  ...gameRows.filter(
    r => String(r.round_id) !== String(savedRow.round_id)
  )
];

await exitGame(true);

// Clear filters that could hide the saved round.

if (roundCourseFilter) {
  roundCourseFilter.value = "";
}

if (roundDateFilter) {
  roundDateFilter.value = "";
}

// Automatically open Recent Rounds.

yourRoundsSection?.classList.remove(
  "roundsCollapsed"
);

if (toggleRoundsBtn) {
  toggleRoundsBtn.textContent = "Hide rounds";
}

renderRoundsList();

yourRoundsSection?.scrollIntoView({
  block: "start"
});

setToast(
  leftToast,
  "Round saved.",
  true
);

  } catch (err) {
    alert(err.message);

  } finally {
    busy = false;
    unlock();
  }
}
// ==========================================================
// DELETE GAME OR REMOVE PERSONAL ROUND
// ==========================================================

  async function deleteGame(personalOnly = false) {
  if (
    busy ||
    closing ||
    !round ||
    !sameAccount()
  ) return;

  const isOwner = round.is_owner === true && !personalOnly;

const isParticipant =
  round.is_owner === false ||
  (round.is_owner === true && personalOnly);
  const isFinished = Boolean(round.finished_at);
  const roundId = round.round_id;

  // Never assume ownership if the server has not confirmed it.

  if (!isOwner && !isParticipant) {
    alert(
      "Unable to confirm round ownership. " +
      "Please reopen the scorecard and try again."
    );
    return;
  }

  // Other players can only remove completed rounds
  // from their own account.

  if (isParticipant && !isFinished) {
    alert(
      "This round must be completed before you can " +
      "remove it from your account."
    );
    return;
  }

  const message = isOwner
    ? "Delete this game and all its scores?\n\n" +
      "This will permanently remove the round for all players."

    : "Remove this round from your account?\n\n" +
      "This round will be removed from your round history, " +
      "personal statistics, handicap calculations and " +
      "playing time statistics.\n\n" +
      "Other players' scorecards and statistics " +
      "will not be affected.";

  if (!confirm(message)) return;

  busy = true;

  const unlock = lockCard();

  try {

    if (isOwner) {

      // MASTER PLAYER — DELETE ENTIRE ROUND

      const data = await request(
        "/" + roundId,
        "DELETE"
      );

      if (!data?.ok || data.deleted !== 1) {
        throw new Error("Game was not deleted.");
      }

      if (
        ["wolf", "ambrose"].includes(round.game_format)
      ) {
        for (
          let n = 1;
          n <= round.holes_count;
          n++
        ) {
          clearHoleChoices(n);
        }
      }

    } else {

      // REGISTERED PARTICIPANT — PERSONAL REMOVAL ONLY

      const data = await api(
        "/api/rounds/" + roundId + "/participation",
        {
          method: "DELETE",
          cache: "no-store"
        }
      );

      if (!data?.ok || data.removed !== true) {
        throw new Error(
          "Round was not removed from your account."
        );
      }
    }

    // Remove the round from the current user's local list.

    gameRows = gameRows.filter(
      r => String(r.round_id) !== String(roundId)
    );

    await exitGame(true);

    renderLists();

    setToast(
      leftToast,
      isOwner
        ? "Game deleted."
        : "Round removed from your account.",
      true
    );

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
html.tr-game-round #gpsMapBallOnGreenBtn {
  opacity:.55;
  pointer-events:none !important;
}
  `;

    style.textContent += `
    #trGameHoleEditor[hidden],
    #trGameHoleEditor [hidden] {
      display:none !important;
    }

    html.tr-game-round #premiumWrap .premGrid.playScoreOpen #playScoreCloseBtn {
      position:absolute !important;
      top:16px !important;
      right:16px !important;
      margin:0 !important;
      z-index:4 !important;
    }

    html.tr-game-round #trGameHoleEditor {
      margin:0;
      padding:0;
    }

    #trGameHoleEditor .trg-editor-heading {
      padding-right:42px;
      margin-bottom:12px;
    }

    #trGameHoleEditor .trg-editor-heading h2 {
      margin:0;
      font-size:20px;
      overflow-wrap:anywhere;
    }

    #trGameHoleEditor .trg-editor-heading p {
      font-size:13px;
      line-height:1.4;
      margin:5px 0 0;
    }

    #trGameHoleEditor .trg-fields {
      display:block;
    }

    #trGameHoleEditor .premRow label {
      display:block;
      margin-bottom:8px;
    }

    #trGameHoleEditor .premBtns select,
    #trGameHoleEditor .trg-extras select {
      width:100%;
    }

    #trGameHoleEditor .trg-extras label {
      display:block;
      margin:12px 0;
    }

    #trGameHoleEditor .trg-saved {
      color:#087d70;
      font-weight:800;
      font-size:13px;
    }

    #trGameHoleEditor .trg-status:empty {
      display:none;
    }

    html.tr-game-round.round-mode #tableWrap:not(.hidden) {
      touch-action:pan-x pan-y !important;
    }

    #trGameTable {
      min-width:0;
      flex-shrink:0;
    }

    #trGameTable .trg-table-scroll {
      width:100%;
      overflow-x:auto;
      -webkit-overflow-scrolling:touch;
      touch-action:pan-x pan-y;
    }

    #trGameTable table {
      width:100%;
      table-layout:fixed;
      border-collapse:separate;
      border-spacing:0;
    }

    #trGameTable th,
    #trGameTable td {
      position:static;
      white-space:normal;
      overflow-wrap:anywhere;
      text-align:center;
      padding:7px 3px;
      font-size:12px;
    }

    #trGameTable thead tr:first-child th:first-child,
    #trGameTable tbody td:first-child,
    #trGameTable tfoot td:first-child {
      position:sticky;
      left:0;
      z-index:2;
      background:#f5f8f9;
      font-weight:800;
      text-align:center;
    }

    #trGameTable .trg-score {
      display:flex;
      align-items:center;
      justify-content:center;
      width:100%;
      min-height:43px;
      padding:4px 2px;
      box-sizing:border-box;
      font-size:17px;
    }

    #trGameTable .trg-points {
      color:#087d70;
    }

    #trGameTable tfoot td {
      font-weight:900;
      border-top:2px solid #147d59;
      background:#e7f0ed;
      padding:14px 2px;
    }

    #trGameTable .trg-card-info {
      font-size:13px;
      color:var(--muted,#637083);
      margin:10px 0;
    }
  `;

    style.textContent += `
    #trGameHoleActions,
    #trGameActionPanel {
      display:none !important;
    }

    html.tr-game-round.round-mode #trGameHoleActions:not([hidden]),
    html.tr-game-round.round-mode #trGameActionPanel:not([hidden]) {
      display:block !important;
      position:fixed;
      left:50%;
      transform:translateX(-50%);
      box-sizing:border-box;
      background:#fff;
      color:#10262b;
      box-shadow:0 5px 20px rgba(0,0,0,.25);
      border-radius:16px;
    }

        html.tr-game-round.round-mode #trGameHoleActions:not([hidden]) {
      top:calc(env(safe-area-inset-top,0px) + 12px);
      max-width:calc(100% - 150px);
      width:240px;
      height:48px;
      z-index:1000080;
    }

        #trGameHoleActions .trg-action-toggle {
      appearance:none;
      background:#fff;
      color:#087d70;
      border:0;
      border-radius:16px;
      width:100%;
      height:48px;
      padding:5px 8px;
      box-sizing:border-box;
      font-size:clamp(12px,3.25vw,14px);
      font-weight:900;
      line-height:18px;
      white-space:nowrap;
      overflow:hidden;
      text-overflow:ellipsis;
      cursor:pointer;
    }

    #trGameHoleActions .trg-action-subtitle {
      display:block;
      color:#637083;
      margin-top:1px;
      font-size:11px;
      line-height:14px;
      font-weight:700;
      white-space:nowrap;
      overflow:hidden;
      text-overflow:ellipsis;
    }

    html.tr-game-round.round-mode #trGameActionPanel:not([hidden]) {
      top:50%;
      transform:translate(-50%,-50%);
      width:calc(100% - 32px);
      max-width:420px;
      max-height:70dvh;
      overflow-y:auto;
      padding:16px;
      z-index:1000190;
    }

    #trGameActionPanel h3,
    #trGameActionPanel h4 {
      margin:12px 0 8px;
    }

    #trGameActionPanel .trg-bar,
    #trGameActionPanel .trg-action-row {
      display:flex;
      justify-content:space-between;
      align-items:center;
      gap:8px;
    }

    #trGameActionPanel select {
      width:100%;
      font-size:16px;
    }

    #trGameActionPanel .trg-action-row > span {
      flex:0 0 58px;
      font-size:13px;
    }

    #trGameActionPanel .trg-shot-buttons {
      display:grid;
      grid-template-columns:repeat(2,minmax(0,1fr));
      gap:8px;
      margin:8px 0;
    }

    #trGameActionPanel .btn2 {
      white-space:normal;
      overflow-wrap:anywhere;
    }

    #trGameActionPanel .trg-action-note {
      font-size:12px;
      margin-bottom:0;
    }

    html.tr-game-round:has(.premGrid.playScoreOpen) #trGameHoleActions,
    html.tr-game-round:has(.premGrid.playScoreOpen) #trGameActionPanel,
    html.tr-game-round:has(#tableWrap:not(.hidden)) #trGameHoleActions,
    html.tr-game-round:has(#tableWrap:not(.hidden)) #trGameActionPanel {
      visibility:hidden !important;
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

    // ==========================================================
  // WOLF AND AMBROSE — CURRENT HOLE SELECTIONS
  // ==========================================================

  const actionBar = el("div");
  actionBar.id = "trGameHoleActions";
  actionBar.hidden = true;

  const actionPanel = el("div");
  actionPanel.id = "trGameActionPanel";
  actionPanel.hidden = true;

  actionPanel.setAttribute(
    "aria-label",
    "Game hole selections"
  );

  document.body.append(actionBar, actionPanel);

  const actionDrafts = new Map();

  let actionScreenKey = "";
  let shotTeam = null;

  function actionKey(n = holeNumber) {
    return "teeradar.game.hole.v1." +
      round.players[0].user_id + "." +
      round.round_id + "." + n;
  }

  // ==========================================================
// GAME WATCH SYNCHRONISATION
// ==========================================================

function revision(value) {
  const time = Date.parse(value ?? "");

  return Number.isFinite(time)
    ? new Date(time).toISOString()
    : "";
}

function choiceRevision(h) {

  return revision(
    h?.hole_game_data?.choice_revision ??
    h?.updated_at
  );
}

function roundScoreRevision(r = round) {

  return Math.max(
    0,
    ...(r?.holes || []).map(
      h => Date.parse(h.updated_at || "") || 0
    )
  );
}

function buildWatchPayload() {

  if (
    !isOpen() ||
    !sameAccount() ||
    round.finished_at
  ) {
    return null;
  }

  const p = round.players[0];

  const teamOnly = [
    "scramble",
    "ambrose"
  ].includes(round.game_format);

  const snapshot = teamOnly
    ? round.course_snapshot
    : p.settings_json?.course_snapshot ||
      round.course_snapshot;

  const scoreFor = h => teamOnly
    ? h?.team_scores?.[p.team_number]
    : h?.player_game_data?.[p.player_number];

  const par = snapshot.pars[holeNumber - 1];

  const saved = scoreFor(
    round.holes.find(
      h => h.hole_number === holeNumber
    )
  );

  const totalScoreToPar = round.holes.reduce(
    (sum, h) => {

      const strokes = scoreFor(h)?.gross_strokes;

      return Number.isInteger(strokes)
        ? sum + strokes -
          snapshot.pars[h.hole_number - 1]
        : sum;

    }, 0
  );

  return {
    roundId: String(round.round_id),

    gameFormat: round.game_format,

    courseName: String(
      round.course || "TeeRadar"
    ),

    hole: holeNumber,

    totalHoles: round.holes_count,

    par,

    frontDistance:
      teeRadarDistanceNumber(gpsFrontDistance),

    middleDistance:
      teeRadarDistanceNumber(gpsMiddleDistance),

    backDistance:
      teeRadarDistanceNumber(gpsBackDistance),

    holeScore: saved?.gross_strokes ?? par,

    totalScoreToPar,

    playerNumber: p.player_number,

    scoreRevision: roundScoreRevision()
  };
}

async function syncWatchRound(force = false) {

  if (
    !teeRadarIsNativeApp() ||
    closing ||
    teeRadarRoundClosing ||
    teeRadarWatchSendInProgress ||
    (
  document.visibilityState !== "visible" &&
  !force
)
  ) return;

  const Watch =
    window.Capacitor?.Plugins?.TeeRadarWatch;

  // Use a dedicated native method for game rounds.

  if (
    typeof Watch?.sendGameRound !== "function"
  ) return;

  const payload = buildWatchPayload();

  if (!payload) return;

  const {
    frontDistance,
    middleDistance,
    backDistance,
    ...important
  } = payload;

  const key = JSON.stringify(important);

  if (
    !force &&
    key === teeRadarLastWatchPayloadKey &&
    Date.now() - teeRadarLastWatchSentAt < 10000
  ) return;

  teeRadarWatchSendInProgress = true;

  try {

    await Watch.setAuthToken({
      token: getToken()
    });

    if (
      !isOpen() ||
      closing ||
      !sameAccount() ||
      round.finished_at ||
      String(round.round_id) !== payload.roundId ||
      holeNumber !== payload.hole ||
      roundScoreRevision() !== payload.scoreRevision
    ) return;

    await Watch.sendGameRound(payload);

    teeRadarLastWatchPayloadKey = key;

    teeRadarLastWatchSentAt = Date.now();

  } catch (err) {

    console.warn(
      "Game Watch sync failed:",
      err.message
    );

  } finally {

    teeRadarWatchSendInProgress = false;
  }
}

let watchRefreshBusy = false;

async function refreshWatchScores() {

  if (
    !isOpen() ||
    closing ||
    busy ||
    dirty ||
    watchRefreshBusy ||
    !sameAccount() ||
    round.finished_at ||
    document.visibilityState !== "visible"
  ) return false;

  watchRefreshBusy = true;

  const active = round;

  const startingRevision =
    roundScoreRevision();

  try {

    const data = await request(
      "/" + active.round_id
    );

    if (
      round !== active ||
      closing ||
      busy ||
      dirty ||
      !sameAccount() ||
      roundScoreRevision() !== startingRevision ||
      !data?.ok ||
      !data.round ||
      !data.summary ||
      String(data.round.round_id) !==
        String(active.round_id)
    ) return false;

    // Reject older responses.

    if (
      roundScoreRevision(data.round) <
      startingRevision
    ) {
      return false;
    }

    const changed =
      data.round.finished_at !== active.finished_at ||
      data.round.holes.some(h => {

        const old = active.holes.find(
          row => row.hole_number === h.hole_number
        );

        return revision(h.updated_at) !==
          revision(old?.updated_at);
      });

    if (changed) {

      round = data.round;
      summary = data.summary;

      render();

      updateHoleActions(true);

      if (round.finished_at) {

  await endTeeRadarWatchRound();

  await endTeeRadarLiveActivity();

} else {

  await syncTeeRadarLiveActivity();
}
    }

    return true;

  } catch (err) {

    console.warn(
      "Game Watch refresh failed:",
      err.message
    );

    return false;

  } finally {

    watchRefreshBusy = false;
  }
}

async function handleWatchCommand(command) {

  if (
    !isOpen() ||
    !sameAccount() ||
    closing ||
    round.finished_at ||
    String(command?.roundId) !==
      String(round.round_id) ||
    command.type !== "change_hole"
  ) return;

  const n = Number(command.hole);

  if (
    !Number.isInteger(n) ||
    n < 1 ||
    n > round.holes_count
  ) return;

  if (dirty || busy) {

    setStatus(
      "Save phone changes before changing holes on the Watch."
    );

  } else {

    changeHole(n);
  }

  await syncWatchRound(true);
}

  function holeChoices() {
    const h = round.holes.find(
      h => h.hole_number === holeNumber
    );

    const currentRevision = choiceRevision(h);
    const key = actionKey();

    let draft = actionDrafts.get(key);

    if (!draft) {
      try {
        draft = JSON.parse(
          localStorage.getItem(key) || "null"
        );
      } catch {}
    }

    if (
  draft &&
  revision(draft.revision) === currentRevision &&
  draft.shots &&
  typeof draft.wolf === "string"
) {
  return draft;
}

    const result = h?.hole_game_data?.result;
    const shots = {};

    for (
      const team of round.settings_json?.teams || []
    ) {
      const n = team.team_number;

      const saved =
        h?.team_scores?.[n]?.selected_shots;

      shots[n] = Array.isArray(saved)
        ? saved.slice()
        : [];
    }

    return {
  revision: currentRevision,

  wolf: result?.lone_wolf
        ? "lone"
        : String(result?.partner_player_number ?? ""),

      shots
    };
  }

  function storeHoleChoices(draft) {
    const key = actionKey();

    actionDrafts.set(key, draft);

    try {
      localStorage.setItem(
        key,
        JSON.stringify(draft)
      );
    } catch {}
  }

  function clearHoleChoices(n) {
    const key = actionKey(n);

    actionDrafts.delete(key);

    try {
      localStorage.removeItem(key);
    } catch {}
  }

  function closeHoleActions() {
    actionPanel.hidden = true;
  }

  function wolfNumber() {
    return (holeNumber - 1) % 4 + 1;
  }

  function wolfOptions() {
    return [
      ["", "Select partner"],
      ["lone", "Lone Wolf"],

      ...round.players
        .filter(
          p => p.player_number !== wolfNumber()
        )
        .map(p => [
          String(p.player_number),
          p.player_name
        ])
    ];
  }

  function setWolfChoice(value) {
    if (
      !isOpen() ||
      busy ||
      closing ||
      round.finished_at ||
      !sameAccount()
    ) return;

    if (
      !wolfOptions().some(([v]) => v === value)
    ) return;

    const draft = holeChoices();

    draft.wolf = value;

    storeHoleChoices(draft);

    if (partner) {
      partner.value = value;
    }

    updateHoleActions(true);
  }

  function wolfSideText(value) {
    if (!value) {
      return "Choose partner after tee shots";
    }

    if (value === "lone") {
      return "Lone Wolf";
    }

    return "Partner: " +
      playerName(Number(value));
  }

  function updateHoleActions(force = false) {
    if (
      !isOpen() ||
      !["wolf", "ambrose"].includes(round.game_format)
    ) {
      actionBar.hidden = true;

      closeHoleActions();

      actionScreenKey = "";

      return;
    }

    const key = actionKey();

    if (key !== actionScreenKey) {
      actionScreenKey = key;

      shotTeam =
        round.players[0]?.team_number;

      closeHoleActions();

      force = true;
    }

    if (!force) return;

    const draft = holeChoices();

    actionBar.replaceChildren();

    const label = round.game_format === "wolf"
      ? "Wolf: " + playerName(wolfNumber())
      : "Ambrose · Selected shots";

    const control = button(label, () => {
      if (
        busy ||
        closing ||
        !sameAccount()
      ) return;

      if (!actionPanel.hidden) {
        closeHoleActions();

      } else {
        actionPanel.hidden = false;
        renderHoleActionPanel();
      }
    });

    control.className = "trg-action-toggle";

    control.append(
      el(
        "span",

        round.game_format === "wolf"
          ? wolfSideText(draft.wolf)
          : "Record or edit a shot",

        "trg-action-subtitle"
      )
    );

    actionBar.append(control);
    actionBar.hidden = false;

    if (!actionPanel.hidden) {
      renderHoleActionPanel();
    }
  }

  function renderHoleActionPanel() {
    if (!isOpen() || actionPanel.hidden) return;

    const draft = holeChoices();

    const readOnly =
      Boolean(round.finished_at);

    const scroll = actionPanel.scrollTop;

    actionPanel.replaceChildren();

    const header = el("div", null, "trg-bar");

    header.append(
      el(
        "strong",
        "Hole " + physicalHole(holeNumber)
      ),

      button("Close", closeHoleActions)
    );

    actionPanel.append(header);

    // ======================================================
    // WOLF PARTNER SELECTION
    // ======================================================

    if (round.game_format === "wolf") {
      const wolf = wolfNumber();

      actionPanel.append(
        el("h3", "Wolf: " + playerName(wolf))
      );

      const select = el("select");

      select.setAttribute(
        "aria-label",
        "Wolf partner"
      );

      for (const [v, label] of wolfOptions()) {
        option(select, v, label);
      }

      select.value = draft.wolf;
      select.disabled = readOnly;

      select.addEventListener("change", () => {
        setWolfChoice(select.value);
      });

      actionPanel.append(select);

      if (draft.wolf) {
        const side = [wolf];

        if (draft.wolf !== "lone") {
          side.push(Number(draft.wolf));
        }

        actionPanel.append(
          el(
            "p",
            "Wolf side: " +
              side.map(playerName).join(" · ")
          ),

          el(
            "p",
            "Opponents: " +
              round.players
                .filter(
                  p => !side.includes(p.player_number)
                )
                .map(p => p.player_name)
                .join(" · ")
          )
        );
      }

    // ======================================================
    // AMBROSE SELECTED SHOTS
    // ======================================================

    } else {
      const teams =
        round.settings_json?.teams || [];

      const team = teams.find(
        t => t.team_number === shotTeam
      ) || teams[0];

      if (!team) return;

      const n = team.team_number;

      shotTeam = n;

      const teamSelect = el("select");

      teamSelect.setAttribute(
        "aria-label",
        "Select team"
      );

      for (const t of teams) {
        option(
          teamSelect,
          t.team_number,
          "Team " + t.team_number
        );
      }

      teamSelect.value = String(n);

      teamSelect.addEventListener("change", () => {
        shotTeam = Number(teamSelect.value);

        actionPanel.scrollTop = 0;

        renderHoleActionPanel();
      });

      actionPanel.append(teamSelect);

      const shots = draft.shots[n] || [];

      function changeShots(next) {
        if (
          busy ||
          closing ||
          round.finished_at ||
          !sameAccount()
        ) return;

        draft.shots[n] = next;

        storeHoleChoices(draft);

        renderHoleActionPanel();
      }

      actionPanel.append(
        el("h3", "Shot " + (shots.length + 1))
      );

      const choices = el(
        "div",
        null,
        "trg-shot-buttons"
      );

      for (
        const p of [...team.player_numbers, null]
      ) {
        const b = button(
          p === null
            ? "Unrecorded / penalty"
            : playerName(p),

          () => changeShots([...shots, p])
        );

        b.disabled =
          readOnly || shots.length >= 99;

        choices.append(b);
      }

      actionPanel.append(choices);

      if (shots.length) {
        const undo = button(
          "Undo last shot",
          () => changeShots(shots.slice(0, -1))
        );

        undo.disabled = readOnly;

        actionPanel.append(
          undo,
          el("h4", "Recorded selections")
        );

        shots.forEach((p, i) => {
          const row = el(
            "label",
            null,
            "trg-action-row"
          );

          const select = el("select");

          select.setAttribute(
            "aria-label",
            "Shot " + (i + 1)
          );

          option(
            select,
            "",
            "Unrecorded / penalty"
          );

          for (
            const member of team.player_numbers
          ) {
            option(
              select,
              member,
              playerName(member)
            );
          }

          select.value =
            p == null ? "" : String(p);

          select.disabled = readOnly;

          select.addEventListener("change", () => {
            const next = shots.slice();

            next[i] =
              select.value === ""
                ? null
                : Number(select.value);

            changeShots(next);
          });

          row.append(
            el("span", "Shot " + (i + 1)),
            select
          );

          actionPanel.append(row);
        });
      }
    }

    actionPanel.append(
      el(
        "p",

        readOnly
          ? "This round is finished."
          : "Selections are saved with the hole score.",

        "muted trg-action-note"
      )
    );

    actionPanel.scrollTop = scroll;
  }

    function updateMapScore() {
    if (!isOpen()) return;

    updateHoleActions();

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

  function buildScorecardCorrection(r, h, group, edited) {
  const format = r.game_format;
  const teamOnly = ["scramble", "ambrose"].includes(format);
  const teams = r.settings_json?.teams || [];
  const members = teamOnly ? teams : r.players;

  const numberKey = teamOnly
    ? "team_number"
    : "player_number";

  const dataKey = teamOnly
    ? "team_scores"
    : "player_scores";

  const saved = teamOnly
    ? h.team_scores
    : h.player_game_data;

  if (
    !h.hole_game_data?.complete ||
    h.hole_game_data?.result?.conceded ||
    Boolean(group.player) === teamOnly ||
    !members.some(m => m[numberKey] === group.n)
  ) {
    throw new Error("This score cannot be edited here.");
  }

  const body = {
    expected_revision: revision(h.updated_at),

    [dataKey]: members.map(m => {
      const n = m[numberKey];
      const old = saved?.[n];

      if (!old) {
        throw new Error("Missing saved score.");
      }

      const target = n === group.n;

      const entry = {
        [numberKey]: n,

        strokes: target
          ? edited.strokes
          : old.gross_strokes ?? null,

        putts: target
          ? edited.putts
          : old.putts ?? null,

        picked_up: target
          ? edited.picked_up
          : old.picked_up === true
      };

      if (
        format === "ambrose" &&
        Array.isArray(old.selected_shots)
      ) {
        entry.selected_shots = old.selected_shots.slice();
      }

      return entry;
    })
  };

  if (format === "shamble") {
    body.selected_drives = Object.fromEntries(
      teams.map(t => [
        t.team_number,
        h.team_scores?.[t.team_number]
          ?.selected_drive_player_number
      ])
    );
  }

  if (format === "wolf") {
    const result = h.hole_game_data.result;

    if (
      !result ||
      (
        !Object.hasOwn(result, "partner_player_number") &&
        result.lone_wolf !== true
      )
    ) {
      throw new Error("Missing saved Wolf selection.");
    }

    body.partner_player_number =
      result.lone_wolf === true
        ? null
        : result.partner_player_number;
  }

  return body;
}

  function editScorecardScore(n, group, field) {
  if (
    busy ||
    closing ||
    !isOpen() ||
    !sameAccount() ||
    round.finished_at ||
    round.is_owner !== true
  ) return;

  if (dirty) {
    alert("Save your current hole changes before editing the scorecard.");
    return;
  }

  const active = round;

  const h = active.holes.find(
    row => row.hole_number === n
  );

  if (
    !h?.hole_game_data?.complete ||
    h.hole_game_data.result?.conceded
  ) return;

  // Protect pending game selections.
  if (["wolf", "ambrose"].includes(active.game_format)) {
    const key = actionKey(n);

    let draft = actionDrafts.get(key);

    if (!draft) {
      try {
        draft = JSON.parse(
          localStorage.getItem(key) || "null"
        );
      } catch {}
    }

    if (
      draft &&
      revision(draft.revision) === choiceRevision(h)
    ) {
      alert("Save the pending game selections for this hole first.");
      return;
    }
  }

  const old = (
    group.player
      ? h.player_game_data
      : h.team_scores
  )?.[group.n];

  if (!old) return;

  // Create a compact score editor.
  const dialog = el("dialog");

  dialog.style.cssText = `
    width:min(92vw,380px);
    max-width:92vw;
    box-sizing:border-box;
    padding:20px;
    border:1px solid #dce4e7;
    border-radius:16px;
    background:#fff;
    color:#10262b;
  `;

  const title = el(
    "h3",
    "Hole " + physicalHole(n) + " · " + group.title
  );

  dialog.setAttribute("aria-label", title.textContent);
  dialog.append(title);

  function numberField(label, value, min) {
    const wrap = el("label", label);

    wrap.style.cssText =
      "display:block;margin:12px 0;";

    const input = el("input");

    input.type = "number";
    input.inputMode = "numeric";
    input.min = String(min);
    input.max = "99";
    input.step = "1";
    input.value = value == null ? "" : String(value);

    input.style.cssText = `
      display:block;
      width:100%;
      padding:12px;
      box-sizing:border-box;
      border:1px solid #cbd5d1;
      border-radius:8px;
      margin-top:6px;
      font-size:18px;
    `;

    wrap.append(input);
    dialog.append(wrap);

    return input;
  }

  const strokes = numberField(
    "Strokes",
    old.gross_strokes,
    1
  );

  const putts = numberField(
    "Putts (optional)",
    old.putts,
    0
  );

  const error = el("p");
  error.setAttribute("role", "status");

  let pickup = null;

  if (
    group.player &&
    !["net_stroke_play", "vegas"].includes(active.game_format)
  ) {
    const label = el("label", " Picked up");

    pickup = el("input");
    pickup.type = "checkbox";
    pickup.checked = old.picked_up === true;

    label.prepend(pickup);
    dialog.append(label);

    const toggle = () => {
      strokes.disabled = putts.disabled = pickup.checked;
    };

    pickup.addEventListener("change", toggle);
    toggle();
  }

  let saving = false;

  const closeEditor = () => {
    dialog.close();
    dialog.remove();
    busy = false;
  };

  dialog.addEventListener("cancel", event => {
    event.preventDefault();

    if (!saving) closeEditor();
  });

  const cancel = button("Cancel", () => {
    if (!saving) closeEditor();
  });

  const save = button("Save score", async () => {
    if (
      saving ||
      round !== active ||
      !sameAccount()
    ) return;

    const picked = pickup?.checked === true;

    const s = picked
      ? null
      : Number(strokes.value);

    const p = picked || putts.value === ""
      ? null
      : Number(putts.value);

    if (
      !picked &&
      (
        !strokes.value ||
        !Number.isInteger(s) ||
        s < 1 ||
        s > 99 ||
        (
          p !== null &&
          (!Number.isInteger(p) || p < 0 || p > s)
        )
      )
    ) {
      error.textContent =
        "Enter valid strokes and putts (0 to strokes).";

      return;
    }

    saving = true;
    save.disabled = cancel.disabled = true;

    error.textContent = "Saving…";

    try {
      const body = buildScorecardCorrection(
        active,
        h,
        group,
        {
          strokes: s,
          putts: p,
          picked_up: picked
        }
      );

      const data = await request(
        "/" + active.round_id + "/holes/" + n,
        "PUT",
        body
      );

      if (!data?.ok || !data.hole || !data.summary) {
        throw new Error("Unexpected saved score response.");
      }

      if (round !== active || !sameAccount()) {
        closeEditor();
        return;
      }

      round.holes = round.holes.map(row =>
        row.hole_number === n ? data.hole : row
      );

      summary = data.summary;

      // Preserve the scorecard's scroll position.
      const scrollLeft =
        gameTable.querySelector(".trg-table-scroll")
          ?.scrollLeft || 0;

      const scrollTop = tableWrap.scrollTop;

      closeEditor();
      render();

      const updatedTable = gameTable.querySelector(
        ".trg-table-scroll"
      );

      if (updatedTable) {
        updatedTable.scrollLeft = scrollLeft;
      }

      tableWrap.scrollTop = scrollTop;

      void syncWatchRound(true);
      void syncTeeRadarLiveActivity();

    } catch (err) {
      if (err.status === 409) {
        closeEditor();

        await refreshWatchScores();

        alert(
          "Scores changed on another device. Please select the score again."
        );

        return;
      }

      error.textContent =
        err.message || "Unable to save score.";

    } finally {
      saving = false;
      save.disabled = cancel.disabled = false;
    }
  }, "");

  const actions = el("div");

  actions.style.cssText =
    "display:flex;justify-content:flex-end;gap:8px;margin-top:12px;";

  actions.append(cancel, save);

  dialog.append(error, actions);

  document.body.append(dialog);

  busy = true;

  try {
    dialog.showModal();

    if (pickup?.checked) {
      pickup.focus();
    } else {
      (field === "putts" ? putts : strokes).focus();
    }

  } catch (err) {
    dialog.remove();
    busy = false;

    alert("Unable to open score editor.");
  }
}

  async function clearGameScorecardHole(n) {
  if (
    busy ||
    closing ||
    !isOpen() ||
    !sameAccount() ||
    round.finished_at ||
    round.is_owner !== true
  ) return;

  if (dirty) {
    alert("Save your pending score changes first.");
    return;
  }

  const active = round;

  const h = active.holes.find(
    row => row.hole_number === n
  );

  if (!h) return;

  if (!confirm(
    "Clear ALL scores and game selections for hole " +
    physicalHole(n) +
    "? Other holes will not be affected."
  )) return;

  busy = true;

  let conflict = false;

  try {
    const data = await request(
      "/" + active.round_id + "/holes/" + n,
      "PUT",
      {
        clear_hole: true,
        expected_revision: revision(h.updated_at)
      }
    );

    if (!data?.ok || !data.hole || !data.summary) {
      throw new Error("Unexpected clear-hole response.");
    }

    if (round !== active || !sameAccount()) return;

    round.holes = round.holes.map(row =>
      row.hole_number === n ? data.hole : row
    );

    summary = data.summary;

    clearHoleChoices(n);

    const scrollLeft =
      gameTable.querySelector(".trg-table-scroll")
        ?.scrollLeft || 0;

    const scrollTop = tableWrap.scrollTop;

    render();

    const updatedTable =
      gameTable.querySelector(".trg-table-scroll");

    if (updatedTable) {
      updatedTable.scrollLeft = scrollLeft;
    }

    tableWrap.scrollTop = scrollTop;

    setStatus(
      "Hole " + physicalHole(n) + " cleared."
    );

    void syncWatchRound(true);
    void syncTeeRadarLiveActivity();

  } catch (err) {
    conflict = err.status === 409;

    alert(
      err.message || "Unable to clear scores."
    );

  } finally {
    busy = false;
  }

  if (conflict) {
    await refreshWatchScores();
  }
}

  // ==========================================================
  // GAME-SPECIFIC FULL SCORECARD
  // ==========================================================

      function table() {
    gameTable.replaceChildren();

    const format = round.game_format;

    const teamOnly =
      ["scramble", "ambrose"].includes(format);

    const points =
      ["stableford", "wolf"].includes(format);

    const teams =
      round.settings_json?.teams || [];

    const groups = [];

    // INDIVIDUAL PLAYER COLUMNS

    if (!teamOnly) {
      for (const p of round.players) {
        groups.push({
          title:
            "P" + p.player_number +
            " • " + p.player_name,

          n: p.player_number,
          player: true,

          snapshot:
            p.settings_json?.course_snapshot ||
            round.course_snapshot,

          cols: [
            ["Strokes", "gross_strokes"],
            ["Putts", "putts"],

            ...(
              points
                ? [["Pts", "points"]]
                : round.use_handicap
                  ? [["Net", "net_strokes"]]
                  : []
            )
          ]
        });
      }
    }

    // TEAM COLUMNS

    for (const team of teams) {
      groups.push({
        title: "Team " + team.team_number,
        n: team.team_number,

        snapshot: round.course_snapshot,

        cols:
          teamOnly
            ? [
                ["Strokes", "gross_strokes"],
                ["Putts", "putts"]
              ]

            : format === "match_play"
              ? [["Result", "match"]]

            : format === "vegas"
              ? [
                  ["Number", "vegas_number"],
                  ["Penalty", "score"]
                ]

            : [
                [
                  round.use_handicap ? "Net" : "Score",
                  "score"
                ]
              ]
      });
    }

    gameTable.append(
      el(
        "p",
        (names[format] || format) + " · " +
          summary.holes_played + "/" +
          round.holes_count + " holes scored",
        "trg-card-info"
      )
    );

    const wrap = el(
      "div",
      null,
      "trg-table-scroll"
    );

    const t = el("table");

    const count = groups.reduce(
      (sum, g) => sum + g.cols.length,
      0
    );

    t.style.minWidth =
      (104 + 60 * count) + "px";

    // RESPONSIVE COLUMN WIDTHS

    const widths = el("colgroup");

    for (
      const width of
      [52, 52, ...Array(count).fill(60)]
    ) {
      const col = el("col");

      col.style.width = width + "px";

      widths.append(col);
    }

    t.append(widths);

    // GROUPED PLAYER AND TEAM HEADINGS

    const head = el("thead");
    const top = el("tr");
    const sub = el("tr");

    for (const label of ["Hole", "Par"]) {
      const th = el("th", label);

      th.rowSpan = 2;

      top.append(th);
    }

    for (const g of groups) {
      const th = el("th", g.title);

      th.colSpan = g.cols.length;

      top.append(th);

      for (const [label] of g.cols) {
        sub.append(el("th", label));
      }
    }

    head.append(top, sub);
    t.append(head);

    const body = el("tbody");

    function entry(h, g) {
      if (!h.hole_game_data?.complete) {
        return null;
      }

      return g.player
        ? h.player_game_data?.[g.n]
        : h.team_scores?.[g.n];
    }

    // HOLE-BY-HOLE SCORES

    for (const h of round.holes) {
      const n = h.hole_number;
      const row = el("tr");

      const holeCell = el(
  "td",
  String(physicalHole(n))
);

const hasScores =
  h.hole_game_data?.complete === true ||
  Object.keys(h.player_game_data || {}).length > 0 ||
  Object.keys(h.team_scores || {}).length > 0;

if (
  hasScores &&
  round.is_owner === true &&
  !round.finished_at
) {
  const clear = el("button", "Clear");

  clear.type = "button";

  clear.style.cssText = `
    display:block;
    width:100%;
    margin-top:4px;
    padding:4px 0;
    font-size:11px;
    color:#b91c1c;
    background:#fff;
    border:1px solid #fecaca;
    border-radius:6px;
    cursor:pointer;
  `;

  clear.setAttribute(
    "aria-label",
    "Clear all scores for hole " + physicalHole(n)
  );

  clear.addEventListener("click", () =>
    clearGameScorecardHole(n)
  );

  holeCell.append(clear);
}

row.append(
  holeCell,

        el(
          "td",
          labelScore(
            round.course_snapshot.pars[n - 1]
          )
        )
      );

      for (const g of groups) {
        const v = entry(h, g);

        for (const [, key] of g.cols) {
          let value = v?.[key];
          let colour = "";

          if (
            key === "match" &&
            h.hole_game_data?.complete
          ) {
            const m = h.hole_game_data.result;

            value = m?.halved
              ? "½"
              : m?.winning_team === g.n
                ? "W"
                : "L";
          }

          if (
            key === "score" &&
            v?.all_picked_up
          ) {
            value = "PU";
          }

          if (key === "gross_strokes") {
            if (v?.picked_up) {
              value = "PU";

            } else if (value != null) {
              colour = scoreDiffClass(
                value,
                g.snapshot.pars[n - 1]
              );
            }
          }

          const cell = el("td");

          const editable =
  round.is_owner === true &&
  !round.finished_at &&
  h.hole_game_data?.complete === true &&
  !h.hole_game_data?.result?.conceded &&
  v != null &&
  ["gross_strokes", "putts"].includes(key);

const score = el(
  editable ? "button" : "span",

  labelScore(value),

  "mini trg-score " +
    colour +
    (key === "points" ? " trg-points" : "")
);

if (editable) {
  score.type = "button";
  score.style.cursor = "pointer";

  score.setAttribute(
    "aria-label",
    "Edit " +
      key.replace("gross_", "") +
      " · Hole " +
      physicalHole(n) +
      " · " +
      g.title
  );

  score.addEventListener("click", () =>
    editScorecardScore(n, g, key)
  );
}

cell.append(score);

          row.append(cell);
        }
      }

      body.append(row);
    }

    // ROUND TOTALS

    const foot = el("tfoot");
    const total = el("tr");

    total.append(
      el("td", "Total"),

      el(
        "td",
        labelScore(
          round.course_snapshot.pars.reduce(
            (a, b) => a + b,
            0
          )
        )
      )
    );

    for (const g of groups) {
      const s = (
        g.player
          ? summary.players?.[g.n]
          : summary.teams?.[g.n]
      ) || {};

      for (const [, key] of g.cols) {
        let value = s[key];

        if (
          key === "gross_strokes" &&
          !g.player &&
          format === "scramble"
        ) {
          value = s.score;
        }

        if (key === "match") {
          value = g.n === 1
            ? summary.match?.team1_holes_won
            : summary.match?.team2_holes_won;
        }

        if (key === "putts") {
          const recorded = round.holes
            .map(h => entry(h, g))
            .filter(v => v && !v.picked_up);

          value =
            recorded.length &&
            recorded.every(v => v.putts != null)

              ? recorded.reduce(
                  (sum, v) => sum + Number(v.putts),
                  0
                )

              : null;
        }

        total.append(
          el("td", labelScore(value))
        );
      }
    }

    foot.append(total);

    t.append(body, foot);
    wrap.append(t);

    gameTable.append(wrap);

    // AMBROSE HANDICAPS AND NET TOTALS

    if (format === "ambrose") {
      for (const team of teams) {
        const s =
          summary.teams?.[team.team_number] || {};

        gameTable.append(
          el(
            "p",
            "Team " + team.team_number +

              " · HCP " +
              labelScore(
                s.team_handicap ??
                team.team_handicap
              ) +

              " · Net " +
              labelScore(s.net_strokes),

            "trg-card-info"
          )
        );
      }
    }

            // AMBROSE SHOT CONTRIBUTIONS

    if (format === "ambrose") {
      for (const team of teams) {
        const s =
          summary.teams?.[team.team_number] || {};

        const recorded =
          s.selected_shots_recorded || 0;

        if (!recorded) continue;

        gameTable.append(
          el(
            "strong",
            "Team " + team.team_number +
              " contributions"
          )
        );

        for (const p of team.player_numbers) {
          const count =
            s.shot_contributions?.[p] || 0;

          gameTable.append(
            el(
              "p",
              playerName(p) + ": " +
                count + " selected · " +
                Math.round(
                  count / recorded * 100
                ) + "%",
              "trg-card-info"
            )
          );
        }

        gameTable.append(
          el(
            "p",
            recorded + " recorded · " +
              (s.unrecorded_strokes || 0) +
              " other strokes",
            "trg-card-info"
          )
        );
      }
    }

    // MATCH PLAY STATUS

    if (
      format === "match_play" &&
      summary.match?.status
    ) {
      const team =
        summary.match.winning_team ??
        summary.match.leading_team;

      gameTable.append(
        el(
          "p",
          (team ? "Team " + team + " · " : "") +
            summary.match.status,

          "trg-card-info"
        )
      );
    }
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

  // Reuse the existing native GPS targets.

  void syncNativeGpsHoleTargets();

void syncTeeRadarLiveActivity();
}

  function mountRound() {
  stopLiveScoreSync();

  // Configure menu permissions for this game round.

  const removeBtn = $("playModeRemoveRoundBtn");
  const deleteBtn = $("playModeDeleteRoundBtn");

  const isOwner = round.is_owner === true;
  const isFinished = Boolean(round.finished_at);

  if (removeBtn) {
    removeBtn.style.display =
      isFinished ? "" : "none";
  }

  if (deleteBtn) {
    deleteBtn.style.display =
      isOwner ? "" : "none";

    deleteBtn.textContent =
      round.players.length > 1
        ? "Delete for Everyone"
        : "Delete round";
  }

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

    // Restrict unsupported legacy shot tracking controls.

document.querySelectorAll(
  "#gpsMapTrackShotBtn, " +
  "#gpsMapBallOnGreenBtn, " +
  "#trackShotBtn, " +
  "#trackShotBallOnGreen"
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

      closeHoleActions();

      actionBar.hidden = true;
      actionScreenKey = "";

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

    closeHoleActions();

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

      case "remove":
  void deleteGame(true);
  break;

case "delete":
  void deleteGame();
  break;

      case "save":
  void finishGame();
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

  const legacyDates = new Map(
    (roundsCache || []).map(r => [
      String(r.id),
      new Date(r.created_at).getTime()
    ])
  );

  document
    .querySelectorAll(".tr-game-list-item")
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

    item.dataset.gameRoundId =
      String(r.round_id);

    // Keep existing active game cards unchanged.

    if (!finished) {
      item.append(
        el(
          "strong",
          r.course || "Golf round"
        ),

        el(
          "p",
          (names[r.game_format] || r.game_format) +
            " · " + r.holes + " holes",
          "muted"
        ),

        button(
          "Open scorecard & GPS",
          () => openRound(r.round_id)
        )
      );

      active.append(item);

      continue;
    }

    // Same design as normal Recent Rounds cards.

    const top = el(
      "div",
      null,
      "top"
    );

    const info = el("div");

    const course =
      r.course || "Golf round";

    const titleParts = [course];

    if (
      r.layout &&
      r.layout.toLowerCase() !== course.toLowerCase()
    ) {
      titleParts.push(r.layout);
    }

    if (
      Number(r.holes) === 9 &&
      r.nine_loop
    ) {
      titleParts.push(
        r.nine_loop === "back"
          ? "Back 9"
          : "Front 9"
      );
    }

    info.append(
      el(
        "div",
        titleParts.join(" — "),
        "title"
      ),

      el(
        "div",
        [
          r.state,
          r.holes + " holes",
          "Players: " + r.players_count,
          names[r.game_format] || r.game_format,
          formatDate(r.created_at)
        ].filter(Boolean).join(" • "),
        "meta"
      )
    );

    const score = el(
      "div",
      r.score_label || "Open",
      "score"
    );

    top.append(info, score);

    item.append(top);

    item.tabIndex = 0;

    item.setAttribute("role", "button");

    item.addEventListener(
      "click",
      () => openRound(r.round_id)
    );

    item.addEventListener(
      "keydown",
      e => {
        if (
          e.key === "Enter" ||
          e.key === " "
        ) {
          e.preventDefault();

          openRound(r.round_id);
        }
      }
    );

    // Insert amongst standard rounds by date.

    const gameTime =
      new Date(r.created_at).getTime();

    item.dataset.gameCreatedAt =
      String(gameTime);

    const before = Array.from(
      recent.children
    ).find(child => {

      const childTime =
        child.dataset.gameCreatedAt !== undefined
          ? Number(child.dataset.gameCreatedAt)
          : legacyDates.get(
              String(child.dataset.id)
            );

      return (
        Number.isFinite(gameTime) &&
        Number.isFinite(childTime) &&
        childTime < gameTime
      );
    });

    recent.insertBefore(
      item,
      before || null
    );
  }

  activeRoundSection.style.display =
    active.children.length
      ? "block"
      : "none";

  roundsEmptyEl.style.display =
    recent.children.length
      ? "none"
      : "block";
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

        refreshGps: paintGps,

    syncWatchRound,

    refreshWatchScores,

    handleWatchCommand,

    buildWatchPayload
  };

  // Synchronise saved scores while the native
  // phone app is visible.

  if (teeRadarIsNativeApp()) {

    const tick = async () => {

      if (
        !isOpen() ||
        closing ||
        document.visibilityState !== "visible"
      ) return;

      await refreshWatchScores();

await syncTeeRadarLiveActivity();
    };

    setInterval(
      () => void tick(),
      3000
    );

    document.addEventListener(
      "visibilitychange",
      () => void tick()
    );
  }

  const ready = refreshList(true);

})();
