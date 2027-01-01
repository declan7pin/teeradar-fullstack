// public/js/gameSetupPreview.js
// Isolated, read-only game setup preview.
// Leave legacy round creation/scoring alone.

(() => {
  "use strict";

  const $ = id => document.getElementById(id);

  // Insert only in the opt-in preview.
  // Existing round setup markup stays intact.

  if (
    typeof getToken !== "function" ||
    !getToken()
  ) return;

  const playersRow =
    $("players")?.closest(".row");

  const playerNamesWrap =
    $("playerNamesWrap");

  if (
    !playersRow ||
    !playerNamesWrap ||
    !$("createFormPanel")
  ) return;

  // Prevent duplicate initialisation.

  if ($("trGameFormatWrap")) return;

  // ============================================================
  // GAME MODE SELECTOR
  // ============================================================

  playersRow.insertAdjacentHTML("beforebegin", `
    <div id="trGameFormatWrap" hidden>

      <label for="trGameFormat">Game mode</label>

      <select id="trGameFormat">
        <option value="stroke_play">
          Stroke Play
        </option>
      </select>

      <p
        class="muted"
        id="trGameFormatMessage"
        role="status"
        style="margin:6px 0 0;"
      ></p>

      <div id="trGameOptions" hidden>

        <label id="trGameHandicapToggleWrap" hidden>
          <input
            id="trGameUseHandicap"
            type="checkbox"
          />
          Use handicaps
        </label>

        <div
          class="muted"
          id="trGameCourseStatus"
          role="status"
        ></div>

        <button
          type="button"
          class="btn2 secondary tr-game-small"
          id="trGameRetryCourse"
          hidden
        >
          Retry course data
        </button>

      </div>

    </div>
  `);

  // ============================================================
  // TEAM SELECTION
  // ============================================================

  playerNamesWrap.insertAdjacentHTML("afterend", `
    <div id="trGameTeams" hidden>

      <div class="tr-game-team-header">

        <label style="margin:0;">
          Team selection
        </label>

        <button
          type="button"
          class="btn2 secondary tr-game-small"
          id="trGameRandomise"
        >
          Randomise
        </button>

      </div>

      <div id="trGameTeamRows"></div>

      <div
        class="muted"
        id="trGameTeamStatus"
        role="status"
      ></div>

    </div>

    <div id="trGameCheckWrap" hidden>

      <div
        id="trGameResult"
        class="tr-game-result"
        role="status"
        aria-live="polite"
      ></div>

    </div>
  `);

  // ============================================================
  // GAME SETUP STYLES
  // ============================================================

  document.head.insertAdjacentHTML("beforeend", `
    <style>

      #trGameFormatWrap[hidden],
      #trGameFormatWrap [hidden],
      #trGameTeams[hidden],
      #trGameTeams [hidden],
      #trGameCheckWrap[hidden],
      #namesGrid .tr-game-player[hidden],
      #namesGrid .tr-game-player [hidden] {
        display:none !important;
      }

      /*
       * Reuse existing tee and nine-hole controls.
       * Applies only to alternative game previews.
       */

      #createFormPanel.tr-game-course #teeWrap {
        display:block !important;
      }

      #createFormPanel.tr-game-course:not(.tr-game-named) #ninesWrap {
  display:none !important;
}

      #createFormPanel.tr-game-course #nineLoopWrap {
        display:none !important;
      }

      #createFormPanel.tr-game-course.tr-game-nine #nineLoopWrap {
        display:block !important;
      }

      #trGameTeams,
      #trGameCheckWrap {
        margin-top:16px;
        padding:12px;
        border:1px solid var(--border);
        border-radius:12px;
      }

      .tr-game-team-header,
      .tr-game-team-row {
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:12px;
      }

      .tr-game-team-row {
        margin-top:8px;
      }

      .tr-game-team-row span {
        overflow-wrap:anywhere;
        min-width:0;
      }

      .tr-game-team-row select {
        width:112px;
        flex:0 0 112px;
      }

      #trGameFormatWrap .tr-game-small,
      #trGameTeams .tr-game-small {
        width:auto;
        min-width:0;
        flex:none;
        padding:7px 12px;
        min-height:34px;
        font-size:12px;
      }

      #trGameHandicapToggleWrap {
        display:flex;
        align-items:center;
        gap:8px;
      }

      #trGameHandicapToggleWrap input {
        width:auto;
        margin:0;
      }

      .tr-game-player {
        margin-top:8px;
        font-size:13px;
      }

      .tr-game-player label {
        margin-top:8px;
        font-size:12px;
      }

      .tr-game-player select,
      .tr-game-player input {
        font-size:14px;
      }

      .tr-game-result {
        margin-top:8px;
        line-height:1.5;
        overflow-wrap:anywhere;
      }

      .tr-game-result p {
        margin:6px 0;
      }

      #trGameTeamStatus,
      #trGameCourseStatus {
        margin-top:6px;
      }

    </style>
  `);

  // ============================================================
  // ELEMENT REFERENCES
  // ============================================================

  const formatSelect =
    $("trGameFormat");

  const form =
    $("createFormPanel");

  const useHandicap =
    $("trGameUseHandicap");

  const nine =
    $("nineLoop");

  const teeSelect =
    $("teeSelect");

  const check =
    $("createRoundBtn");

  const result =
    $("trGameResult");

  const originalCreateLabel =
    check.textContent;

  let priorCreateDisabled = false;
  let wasActive = false;

  let sharedTee = "";

  let originalTeeOptions = null;
  let originalTeeValue = "";
  let previewOptionSignature = null;

  const formats = new Map();
  const profiles = new Map();

  // ============================================================
  // GAME CONFIGURATION
  // ============================================================

  const fixedTeams = new Set([
    "match_play",
    "scramble",
    "ambrose",
    "best_ball",
    "shamble",
    "vegas"
  ]);

  const oneTeamAllowed = new Set([
    "scramble",
    "ambrose",
    "shamble"
  ]);

  let courseId = null;
let courseSelectionConfirmed = false;

let selectedDirectoryId = null;
  let validatedSelection;
  let validatedTeeValue = "";
let namedLayout = null;
let courseLayoutKey = null;
let layoutPending = false;

let fixedNine = "";
let originalNineControl = null;

  let selectedCourseLabel = "";
  let selectedCourseState = "";

  let course = null;
  let courseLoading = false;
  let courseError = "";

  let courseRequest = 0;
  let revision = 0;
  let checking = false;

  let profileToken = null;
  let lastCount = 0;

  const slots = Array.from(
    { length: 4 },
    () => ({
      identity: null,
      manual: "",
      team: ""
    })
  );

  const count = () =>
    Number(playersEl.value);

  const format = () =>
    formatSelect.value;

  const definition = () =>
    formats.get(format());

  const active = () =>
    !currentRoundId &&
    formats.has(format()) &&
    format() !== "stroke_play";

  const usesHandicap = () =>
    definition()?.handicap === "required" ||
    (
      definition()?.handicap === "optional" &&
      useHandicap.checked
    );

  const nameFor = i =>
    String(playerNames[i] || "").trim() ||
    (
      i === 0
        ? "You"
        : "Player " + (i + 1)
    );

  const identityFor = i =>
    i === 0
      ? "me"
      : (
          Number(playerUserIds[i]) > 0
            ? String(playerUserIds[i])
            : "guest"
        );

  const isFixed = () =>
    fixedTeams.has(format());

  // ============================================================
  // GENERAL HELPERS
  // ============================================================

  function el(tag, text, cls) {
    const node =
      document.createElement(tag);

    if (text != null) {
      node.textContent = text;
    }

    if (cls) {
      node.className = cls;
    }

    return node;
  }

  function option(value, label) {
    const node =
      el("option", label);

    node.value = value;

    return node;
  }

  function invalidate() {
    revision++;
    result.replaceChildren();
  }

  function message(text) {
    result.replaceChildren(
      el("p", text)
    );
  }

  function handicapText(n) {
    return n < 0
      ? "+" + Math.abs(n)
      : String(n);
  }

  function errorText(err) {
    const data = err?.data;

    const details = [
      ...(
        Array.isArray(data?.errors)
          ? data.errors
          : []
      ),
      data?.message
    ].filter(Boolean);

    const friendly = {

      course_data_not_loaded:
        "Course details are not loaded. Select the course from the GolfAPI directory again.",

      invalid_manual_handicap:
        "Enter a valid handicap for each guest.",

      duplicate_registered_player:
        "A TeeRadar player has been selected more than once.",

      player_not_available:
        "A selected player is no longer available.",

      invalid_course_setup:
        "The selected course, tee or rating is unavailable.",

      invalid_player_course_setup:
        "A player's tee or rating is unavailable."

    };

    return [
      friendly[data?.error] ||
      err?.message ||
      "Could not check game setup.",
      ...details
    ].join(" ");
  }

  // ============================================================
  // TEERADAR HANDICAP LOOKUP
  // ============================================================

  function requestProfile(id) {

    if (
      id === "guest" ||
      profiles.has(id)
    ) return;

    const state = {
      loading: true,
      player: null,
      error: false
    };

    profiles.set(id, state);

    api(
      "/api/game-scoring/handicap/" +
        encodeURIComponent(id),
      {
        cache: "no-store"
      }
    )
      .then(data => {

        if (!data?.ok || !data.player) {
          throw new Error(
            "Handicap unavailable"
          );
        }

        state.player = data.player;

      })
      .catch(() => {
        state.error = true;
      })
      .finally(() => {

        state.loading = false;

        if (
          profiles.get(id) === state &&
          active()
        ) {
          safeRender();
        }

      });
  }

  // ============================================================
  // COURSE DATA
  // ============================================================

    // ============================================================
  // RESOLVE EXISTING COURSE SELECTIONS
  // ============================================================

  function normaliseCourseName(value) {

    return String(value || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  }

  function savedCourseDetails(label) {

    const name =
      normaliseCourseName(label);

    const match = name.match(
      /\b(front|back)\s+(?:9|nine)(?:\s+holes?)?$/
    );

    const baseName = name.replace(
      /\s+(?:(?:front|back)\s+(?:9|nine)(?:\s+holes?)?|(?:9|18)\s+holes?)$/,
      ""
    );

    return {
      baseName,
      fixedNine: match ? match[1] : ""
    };

  }

  async function resolveSavedCourse(label, state) {

    const details =
      savedCourseDetails(label);

    const baseName =
      details.baseName;

    if (!baseName) {
      throw new Error(
        "Select a course first."
      );
    }

    const data = await api(
      "/api/gps/search?q=" +
        encodeURIComponent(baseName) +
        "&country=AU&state=" +
        encodeURIComponent(state),
      {
        cache: "no-store"
      }
    );

    const matches = new Map();

    for (const c of data?.courses || []) {

      const id = String(
        c.provider_course_id ||
        c.courseID ||
        c.id ||
        ""
      ).trim();

      const club = normaliseCourseName(
        c.club ||
        c.clubName ||
        c.club_name
      );

      const courseName = normaliseCourseName(
        c.course ||
        c.courseName ||
        c.course_name
      );

      const exactNames = [
        club,
        courseName,
        [club, courseName]
          .filter(Boolean)
          .join(" ")
      ];

      if (
        !id ||
        !exactNames.includes(baseName)
      ) {
        continue;
      }

      const numHoles = Number(
        c.numHoles ??
        c.holes ??
        c.num_holes
      );

      if (
        details.fixedNine === "back" &&
        numHoles !== 18
      ) {
        continue;
      }

      matches.set(id, id);

    }

    if (matches.size !== 1) {

      throw new Error(
        matches.size > 1
          ? "Multiple course layouts match. Select the exact GolfAPI course layout."
          : "No exact GolfAPI match for this saved course. Select its GolfAPI directory entry."
      );

    }

    return {

      id:
        matches.keys().next().value,

      fixedNine:
        details.fixedNine

    };

  }

    // ============================================================
  // NAMED COURSE LAYOUT RESOLUTION
  // ============================================================

  function normaliseClub(value) {
    return normaliseCourseName(value).replace(
      /\s+golf(?:\s+(?:club|course|complex|links))?$/,
      ""
    ).trim();
  }

  function normaliseNamedNine(value, club) {

  const name = normaliseCourseName(value);

  // TeeRadar uses Lakes.
  // GolfAPI uses Lake.

  if (
    club === "collier park" &&
    name === "lakes"
  ) {
    return "lake";
  }

  return name;

}

  function parseNamedLayoutLabel(value) {
    const raw = String(value || "").trim();

    const match = raw.match(
      /^(.*?)\s+[-–—]+(?:\s*[-–—]+)*\s+(.+)$/
    );

    if (!match || savedCourseDetails(raw).fixedNine) {
      return null;
    }

    if (/^(?:9|18)\s*holes?$/i.test(match[2].trim())) {
      return null;
    }

    const club = normaliseClub(match[1]);

    const names = match[2]
  .split(/\s*[+/]\s*/)
  .map(name => normaliseNamedNine(name, club))
  .filter(Boolean);

    return club && names.length
      ? { club, names }
      : null;
  }

  function currentNamedLayout() {

    // An explicit GolfAPI selection already identifies
    // its exact course layout.

    if (selectedDirectoryId || !courseSelectionConfirmed) {
      return null;
    }

    if (savedCourseDetails(selectedCourseLabel).fixedNine) {
      return null;
    }

    const selected =
      parseNamedLayoutLabel(selectedCourseLabel);

    const club =
      selected?.club ||
      normaliseClub(
        savedCourseDetails(selectedCourseLabel).baseName
      );

    const holes = Number(holesEl.value);

    function readNine(id) {

      const value =
        String($(id)?.value || "").trim();

      const parsed =
        parseNamedLayoutLabel(value);

      if (parsed) {

        return parsed.club === club &&
          parsed.names.length === 1
          ? parsed.names[0]
          : "";

      }

      const name =
  normaliseNamedNine(value, club);

      if (
        !name ||
        normaliseClub(value) === club ||
        /\b(?:front|back)\s+(?:9|nine)(?:\s+holes?)?$/.test(name) ||
        /\b(?:9|18)\s+holes?$/.test(name) ||
        /\bgolf\b/.test(name)
      ) {
        return "";
      }

      return name;

    }

    // Reuse the original named-nine dropdowns.

    if ($("ninesWrap")?.style?.display === "block") {

      const names = holes === 9
        ? [readNine("nineSingle")]
        : [
            readNine("nineFront"),
            readNine("nineBack")
          ];

      if (names.every(Boolean)) {

        return {
          club,
          names,
          holes
        };

      }

    }

    if (
      selected &&
      (holes === 9 || selected.names.length === 2)
    ) {

      return {
        club,

        names:
          selected.names.length === holes / 9
            ? selected.names
            : [],

        holes
      };

    }

    return null;

  }

  async function cachedGameCourse(id) {

    const data = await api(
      "/api/game-scoring/course/" +
        encodeURIComponent(id),
      {
        cache: "no-store"
      }
    );

    if (
      !data?.ok ||
      !data.course ||
      String(data.course.course_id) !== id
    ) {

      throw new Error(
        "Game course data unavailable."
      );

    }

    return data.course;

  }

  async function resolveNamedCourse(spec, state, request) {

    if (
      !spec.club ||
      ![9, 18].includes(spec.holes) ||
      spec.names.length !== spec.holes / 9
    ) {

      throw new Error(
        "Select the exact named nine or both nines in playing order."
      );

    }

    const data = await api(
      "/api/gps/search?q=" +
        encodeURIComponent(spec.club) +
        "&country=AU&state=" +
        encodeURIComponent(state),
      {
        cache: "no-store"
      }
    );

    if (
      request !== courseRequest ||
      !active()
    ) return null;

    const entries = [];
    const clubNames = new Set();

    for (const c of data?.courses || []) {

      const rawClub =
        c.club ||
        c.clubName ||
        c.club_name;

      if (
        normaliseClub(rawClub) !== spec.club
      ) continue;

      clubNames.add(
        normaliseCourseName(rawClub)
      );

      const id = String(
        c.provider_course_id ||
        c.courseID ||
        c.id ||
        ""
      ).trim();

      const title = String(
        c.course ||
        c.courseName ||
        c.course_name ||
        ""
      );

      const names = title
        .split("+")
        .map(normaliseCourseName)
        .filter(Boolean);

      const holes = Number(
        c.numHoles ??
        c.holes ??
        c.num_holes
      );

      if (id && names.length) {

        entries.push({
          id,
          title,
          names,
          holes
        });

      }

    }

    if (clubNames.size > 1) {

      throw new Error(
        "Multiple clubs match this saved course. Select its exact directory entry."
      );

    }

    const candidates = [];

    for (const c of entries) {

      if (spec.holes === 18) {

        // Never reverse or substitute an 18-hole layout.

        if (
          c.holes === 18 &&
          c.names.length === 2 &&
          c.names[0] === spec.names[0] &&
          c.names[1] === spec.names[1]
        ) {

          candidates.push({
            ...c,
            loop: "",
            priority: 0
          });

        }

      } else {

        const name = spec.names[0];

        // Prefer a dedicated nine-hole course.

        if (
          c.holes === 9 &&
          c.names.length === 1 &&
          c.names[0] === name
        ) {

          candidates.push({
            ...c,
            loop: "front",
            priority: 0
          });

        } else if (
          c.holes === 18 &&
          c.names.length === 2
        ) {

          // Prefer repeated nines:
          // Pines + Pines, Island + Island, etc.

          if (
            c.names[0] === name &&
            c.names[1] === name
          ) {

            candidates.push({
              ...c,
              loop: "front",
              priority: 1
            });

          } else if (c.names[0] === name) {

            candidates.push({
              ...c,
              loop: "front",
              priority: 2
            });

          } else if (c.names[1] === name) {

            candidates.push({
              ...c,
              loop: "back",
              priority: 3
            });

          }

        }

      }

    }

    if (!candidates.length) {

      throw new Error(
        "No exact GolfAPI layout matches the selected nines."
      );

    }

    candidates.sort((a, b) =>
      a.priority - b.priority ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id)
    );

    const bestPriority =
      candidates[0].priority;

    const preferredIds = new Set(
      candidates
        .filter(c => c.priority === bestPriority)
        .map(c => c.id)
    );

    if (
      bestPriority <= 1 &&
      preferredIds.size > 1
    ) {

      throw new Error(
        "Multiple matching layouts found. Select the exact GolfAPI directory entry."
      );

    }

    const tried = new Set();

    for (const c of candidates) {

      if (
        request !== courseRequest ||
        !active()
      ) return null;

      if (tried.has(c.id)) continue;

      tried.add(c.id);

      try {

        const cached =
          await cachedGameCourse(c.id);

        if (
          request !== courseRequest ||
          !active()
        ) return null;

        const actualNames = String(
          cached.course_name || ""
        )
          .split("+")
          .map(normaliseCourseName)
          .filter(Boolean);

        // Confirm the cached course matches
        // the exact directory layout.

        if (
          normaliseClub(cached.club_name) !== spec.club ||
          Number(cached.num_holes) !== c.holes ||
          JSON.stringify(actualNames) !==
            JSON.stringify(c.names)
        ) {

          throw new Error(
            "Cached course layout does not match the selected nines."
          );

        }

        return {
          id: c.id,
          fixedNine: c.loop,
          course: cached
        };

      } catch (err) {

        if (
          request !== courseRequest ||
          !active()
        ) return null;

        // Only try another candidate when
        // the exact layout is not cached.

        if (
          err?.data?.error !==
          "course_data_not_loaded"
        ) throw err;

      }

    }

    throw new Error(
      "The matching GolfAPI layout is not loaded yet. Select its directory entry to load it."
    );

  }

  // ============================================================
  // SYNCHRONISE GAME COURSE
  // ============================================================

  function syncGameCourse(force = false) {

    if (
      !active() ||
      !courseSelectionConfirmed ||
      layoutPending
    ) return;

    const spec =
      currentNamedLayout();

    const key = JSON.stringify([
      selectedDirectoryId,
      selectedCourseLabel,
      selectedCourseState,
      spec
    ]);

    if (
      key === courseLayoutKey &&
      !force
    ) {

      safeRender();
      return;

    }

    restoreTee();
    restoreNine();

    courseLayoutKey = key;
    namedLayout = spec;

    courseId =
      selectedDirectoryId;

    fixedNine = validatedSelection
  ? (
      Number(validatedSelection.holes) === 9
        ? validatedSelection.nine_loop
        : ""
    )
  : savedCourseDetails(selectedCourseLabel).fixedNine;

    sharedTee = "";

    void loadCourse();

  }

  // ============================================================
  // LOAD GAME COURSE DATA
  // ============================================================

  async function loadCourse() {

    const request = ++courseRequest;

    const label = selectedCourseLabel;
    const state = selectedCourseState;

    restoreTee();
    restoreNine();

    course = null;
    courseError = "";

    courseLoading = Boolean(
      courseSelectionConfirmed &&
      label &&
      state &&
      active()
    );

    invalidate();
    safeRender();

    if (!courseLoading) return;

    try {

      let id = courseId;
      let loadedCourse = null;

      if (namedLayout) {

        const resolved =
          await resolveNamedCourse(
            namedLayout,
            state,
            request
          );

        if (
          !resolved ||
          request !== courseRequest ||
          !active()
        ) return;

        id = resolved.id;
        fixedNine = resolved.fixedNine;
        courseId = id;
        loadedCourse = resolved.course;

      }

      if (!id) {

        const resolved =
          await resolveSavedCourse(
            label,
            state
          );

        if (
          request !== courseRequest ||
          !active()
        ) return;

        id = resolved.id;
        fixedNine = resolved.fixedNine;
        courseId = id;

      }

      if (!loadedCourse) {

        loadedCourse =
          await cachedGameCourse(id);

      }

      if (
        request !== courseRequest
      ) return;

      if (
        fixedNine === "back" &&
        Number(loadedCourse.num_holes) !== 18
      ) {

        throw new Error(
          "The selected course does not have a Back 9."
        );

      }

      course = loadedCourse;

    } catch (err) {

      if (
        request === courseRequest
      ) {

        courseError =
          errorText(err);

      }

    } finally {

      if (
        request === courseRequest
      ) {

        courseLoading = false;

        safeRender();

      }

    }

  }

  function syncValidatedGameModes() {

  if (!formats.has("stroke_play")) return;

  const selectedTeeRated =
    validatedSelection?.tees?.some(tee =>
      (tee.rating_categories || []).some(category =>
        JSON.stringify([
          String(tee.tee_id),
          category
        ]) === validatedTeeValue
      )
    );

  const strokeOnly = Boolean(
    validatedSelection &&
    validatedTeeValue &&
    !selectedTeeRated
  );

  const previous =
    formatSelect.value || "stroke_play";

  const available = [...formats.values()].filter(f =>
    !strokeOnly || f.format === "stroke_play"
  );

  formatSelect.replaceChildren(
    ...available.map(f =>
      option(f.format, f.name)
    )
  );

  const next = available.some(
    f => f.format === previous
  )
    ? previous
    : "stroke_play";

  if (next !== previous) {

    slots.forEach(s => {
      s.team = "";
    });

    useHandicap.checked = false;
  }

  formatSelect.value = next;
}

  function chooseCourse(
  id,
  confirmed = false,
  order = undefined,
  teeValue = ""
) {

  validatedSelection = order;
  validatedTeeValue = String(teeValue || "");
    syncValidatedGameModes();

    restoreTee();
    restoreNine();

    selectedDirectoryId =
      id ? String(id) : null;

    courseId =
      selectedDirectoryId;

    courseSelectionConfirmed =
  confirmed && (order === undefined || Boolean(order));

    namedLayout = null;
    courseLayoutKey = null;

    layoutPending =
      confirmed && !id;

    selectedCourseLabel =
      courseEl.value.trim();

    selectedCourseState =
      stateEl.value;

    fixedNine = confirmed
      ? savedCourseDetails(
          selectedCourseLabel
        ).fixedNine
      : "";

    course = null;
    courseError = "";
    courseLoading = false;

    courseRequest++;

    sharedTee = "";

    invalidate();
    safeRender();

    if (
      active() &&
      confirmed &&
      !layoutPending
    ) {

      syncGameCourse();

    }

  }

  // ============================================================
  // EXISTING FRONT / BACK 9 SELECTOR
  // ============================================================

  function restoreNine() {

    if (!originalNineControl) return;

    nine.value =
      originalNineControl.value;

    nine.disabled =
      originalNineControl.disabled;

    originalNineControl = null;

  }

  function syncFixedNine() {

    if (
      active() &&
      course &&
      !namedLayout &&
      fixedNine &&
      Number(holesEl.value) === 9 &&
      Number(course.num_holes) === 18
    ) {

      if (!originalNineControl) {

        originalNineControl = {
          value: nine.value,
          disabled: nine.disabled
        };

      }

      nine.value = fixedNine;
      nine.disabled = true;

    } else {

      restoreNine();

    }

  }

  function loop() {

  if (
    validatedSelection &&
    Number(validatedSelection.holes) ===
      Number(holesEl.value) &&
    ["front", "back"].includes(
      validatedSelection.nine_loop
    )
  ) {
    return validatedSelection.nine_loop;
  }

  if (
    Number(holesEl.value) !== 9
  ) return "front";

    if (
      Number(course?.num_holes) === 9
    ) return "front";

    if (fixedNine) {
      return fixedNine;
    }

    return ["front", "back"].includes(
      nine.value
    )
      ? nine.value
      : "";

  }

  // ============================================================
  // AVAILABLE TEE RATINGS
  // ============================================================

  function ratingOptions() {

    if (validatedSelection !== undefined) {
  if (
    !course ||
    !validatedSelection ||
    String(course.course_id) !== String(validatedSelection.course_id) ||
    Number(holesEl.value) !== Number(validatedSelection.holes)
  ) return [];

  const options = new Map();

  for (const tee of validatedSelection.tees || []) {
    if (tee.tee_id == null || !tee.tee_name) continue;

    for (const category of tee.rating_categories || []) {
      if (!["men", "women"].includes(category)) continue;

      const value = JSON.stringify([
        String(tee.tee_id),
        category
      ]);

      options.set(value, {
        value,
        label: tee.tee_name + " · " +
          (category === "men" ? "Men" : "Women")
      });
    }
  }

  return [...options.values()];
}

    const options = [];

    const suffix =
      Number(holesEl.value) === 9
        ? "_" + loop() + "9"
        : "";

    for (const tee of course?.tees || []) {

      for (
        const category of ["men", "women"]
      ) {

        const slope =
          tee[
            "slope_" +
            category +
            suffix
          ];

        const rating =
          tee[
            "course_rating_" +
            category +
            suffix
          ];

        // Do not silently substitute an
        // unadjusted playing handicap.

        if (
          !(
            Number(slope) > 0 &&
            Number(rating) > 0
          )
        ) {
          continue;
        }

        options.push({

          value: JSON.stringify([
            String(tee.tee_id),
            category
          ]),

          label:
            tee.tee_name +
            " · " +
            (
              category === "men"
                ? "Men"
                : "Women"
            )

        });
      }
    }

    return options;
  }

  // ============================================================
  // REUSE EXISTING TEE COLOUR SELECTOR
  // ============================================================

  function optionList() {

    return Array.from(
      teeSelect.options,
      o => ({
        value: o.value,
        label: o.textContent
      })
    );
  }

  function restoreTee() {

    if (originalTeeOptions !== null) {

      // Do not overwrite a newer legacy
      // tee selector refresh.

      if (
        JSON.stringify(optionList()) ===
        previewOptionSignature
      ) {

        teeSelect.replaceChildren(
          ...originalTeeOptions.map(
            o => option(o.value, o.label)
          )
        );

        teeSelect.value =
          originalTeeValue;

      }
    }

    originalTeeOptions = null;
    previewOptionSignature = null;
  }

  function syncSharedTee() {
    if (validatedSelection !== undefined) {
  restoreTee();

  sharedTee =
    active() &&
    course &&
    ratingOptions().some(
      o => o.value === validatedTeeValue
    )
      ? validatedTeeValue
      : "";

  return;
}

    if (!active() || !course) {

      restoreTee();

      return;
    }

    const existingOptions =
      optionList();

    if (
      previewOptionSignature === null ||
      JSON.stringify(existingOptions) !==
        previewOptionSignature
    ) {

      originalTeeOptions =
        existingOptions;

      originalTeeValue =
        teeSelect.value;

    }

    const options =
      ratingOptions();

    if (
      !options.some(
        o => o.value === sharedTee
      )
    ) {
      sharedTee = "";
    }

    // Retain the current tee where there
    // is exactly one matching rating.

    if (!sharedTee && originalTeeValue) {

      const matches = options.filter(
        o =>
          o.label
            .split(" · ")[0]
            .toLowerCase() ===
          String(originalTeeValue)
            .trim()
            .toLowerCase()
      );

      if (matches.length === 1) {
        sharedTee =
          matches[0].value;
      }
    }

    const target = [
      {
        value: "",
        label: "Select tee / rating"
      },
      ...options
    ];

    const signature =
      JSON.stringify(target);

    if (
      signature !==
      JSON.stringify(existingOptions)
    ) {

      teeSelect.replaceChildren(
        ...target.map(
          o => option(o.value, o.label)
        )
      );

    }

    previewOptionSignature =
      signature;

    teeSelect.value =
      sharedTee;
  }

    function courseStatus() {

  const showNine =
  !validatedSelection &&
  !namedLayout &&
    Number(holesEl.value) === 9 &&
    Number(course?.num_holes) === 18;

  form.classList.toggle(
    "tr-game-named",
    Boolean(validatedSelection || namedLayout)
  );

    form.classList.toggle(
      "tr-game-course",
      Boolean(course)
    );

    form.classList.toggle(
      "tr-game-nine",
      showNine
    );

    syncFixedNine();
    syncSharedTee();

    $("trGameRetryCourse").hidden =
      !courseError;

    let status = "";

if (layoutPending) {

  status =
    "Updating course layout…";

} else if (courseLoading) {

  status =
    "Loading course tees and ratings…";

    } else if (courseError) {

      status =
        courseError;

    } else if (!courseId) {

      status =
        "Select a course from the course search results.";

    } else if (course) {

      if (
        fixedNine &&
        Number(holesEl.value) !== 9
      ) {

        status =
          "Select 9 holes for this saved layout, or choose the full course.";

      } else if (
        Number(holesEl.value) >
        Number(course.num_holes)
      ) {

        status =
          "This is a 9-hole course. Select 9 holes above.";

      } else if (
        showNine &&
        !nine.value
      ) {

        status =
          "Select front or back 9.";

      } else if (
        !ratingOptions().length
      ) {

        status =
          "No rated tees are available for this layout.";

      } else {

        status = "";

      }

    }

    $("trGameCourseStatus").textContent =
      status;

  }

  // ============================================================
  // TEAM VALIDATION
  // ============================================================

  function validTeams(teams) {

    const n = teams.length;

    if (
      teams.some(
        t => t !== "1" && t !== "2"
      )
    ) {
      return false;
    }

    const a =
      teams.filter(
        t => t === "1"
      ).length;

    const b = n - a;

    // Match Play: 1v1 or 2v2.

    if (format() === "match_play") {

      return (
        (n === 2 || n === 4) &&
        a === b
      );

    }

    // Vegas: 2v2.

    if (format() === "vegas") {

      return (
        n === 4 &&
        a === 2
      );

    }

    // Best Ball: 1v1, 2v1 or 2v2.

    if (format() === "best_ball") {

      return (
        n >= 2 &&
        n <= 4 &&
        a > 0 &&
        b > 0 &&
        Math.max(a, b) <= 2
      );

    }

    // Scramble, Ambrose and Shamble:
    // one team of 2–4 players or 2v2.

    if (
      oneTeamAllowed.has(format())
    ) {

      return (
        n >= 2 &&
        n <= 4 &&
        (
          a === n ||
          b === n ||
          (n === 4 && a === 2)
        )
      );

    }

    return false;
  }

  function teamStatus() {

    const status =
      $("trGameTeamStatus");

    const chosen =
      slots
        .slice(0, count())
        .map(s => s.team);

    if (!isFixed()) return;

    if (!chosen.every(Boolean)) {

      status.textContent =
        "Assign every player to a team.";

    } else if (
      !validTeams(chosen)
    ) {

      status.textContent =
        "This team combination is not valid for " +
        definition().name +
        ".";

    } else {

      status.textContent = "";

    }
  }

  // ============================================================
  // RENDER TEAM SELECTION
  // ============================================================

  function renderTeams() {

    const show =
      active() && isFixed();

    $("trGameTeams").hidden =
      !show;

    if (!show) return;

    const rows =
      $("trGameTeamRows");

    if (
      rows.children.length !== count()
    ) {

      rows.replaceChildren();

      for (
        let i = 0;
        i < count();
        i++
      ) {

        const row =
          el(
            "div",
            null,
            "tr-game-team-row"
          );

        const label =
          el("span");

        const select =
          el("select");

        select.setAttribute(
          "aria-label",
          "Team for Player " + (i + 1)
        );

        select.append(
          option("", "Select team"),
          option("1", "Team 1"),
          option("2", "Team 2")
        );

        select.addEventListener(
          "change",
          () => {

            slots[i].team =
              select.value;

            invalidate();
            teamStatus();

          }
        );

        row.append(
          label,
          select
        );

        rows.append(row);
      }
    }

    Array.from(
      rows.children
    ).forEach(
      (row, i) => {

        row.firstElementChild.textContent =
          nameFor(i);

        row.lastElementChild.value =
          slots[i].team;

      }
    );

    $("trGameRandomise").disabled =
      !(
        definition()?.allowedPlayers || []
      ).includes(count());

    teamStatus();
  }

  // ============================================================
  // RANDOMISE TEAMS
  // ============================================================

  function randomise() {

    const n = count();

    const possible = [];

    for (
      let mask = 0;
      mask < (1 << n);
      mask++
    ) {

      const teams = Array.from(
        { length: n },
        (_, i) =>
          (mask & (1 << i))
            ? "2"
            : "1"
      );

      if (!validTeams(teams)) {
        continue;
      }

      /*
       * Four players:
       * randomise into two competing teams.
       *
       * Two or three players in a
       * single-team format:
       * put everyone in Team 1.
       */

      if (
        oneTeamAllowed.has(format()) &&
        (
          n === 4
            ? teams.every(
                t => t === teams[0]
              )
            : teams.some(
                t => t !== "1"
              )
        )
      ) {
        continue;
      }

      possible.push(teams);
    }

    if (!possible.length) return;

    const teams =
      possible[
        Math.floor(
          Math.random() * possible.length
        )
      ];

    teams.forEach(
      (t, i) => {
        slots[i].team = t;
      }
    );

    invalidate();
    renderTeams();
  }

  // ============================================================
  // PLAYER HANDICAP FIELDS
  // ============================================================

  function playerExtras(i, wrap) {

    let extras =
      wrap.querySelector(
        ".tr-game-player"
      );

    if (!extras) {

      extras =
        el(
          "div",
          null,
          "tr-game-player"
        );

      const hcStatus =
        el("div", null, "muted");

      hcStatus.dataset.role =
        "handicap-status";

      const hcLabel =
        el(
          "label",
          "Handicap (e.g. 18.4 or -2 for +2)"
        );

      hcLabel.dataset.role =
        "handicap-label";

      const hcInput =
        el("input");

      hcInput.type = "number";
      hcInput.min = "-20";
      hcInput.max = "54";
      hcInput.step = "0.1";
      hcInput.inputMode = "decimal";
      hcInput.placeholder = "Enter handicap";

      hcInput.setAttribute(
        "aria-label",
        "Handicap for Player " +
          (i + 1)
      );

      hcInput.addEventListener(
        "input",
        () => {

          slots[i].manual =
            hcInput.value;

          invalidate();

        }
      );

      hcLabel.append(hcInput);

      extras.append(
        hcStatus,
        hcLabel
      );

      wrap.append(extras);
    }

    extras.hidden =
      !active();

    if (!active()) return;

    const slot =
      slots[i];

    const identity =
      identityFor(i);

    // Clear stale manual handicaps when
    // a player changes between a guest
    // and a registered account.

    if (
      slot.identity !== identity
    ) {

      slot.identity =
        identity;

      slot.manual = "";

    }

    if (usesHandicap()) {
      requestProfile(identity);
    }

    const state =
      profiles.get(identity);

    const hc =
      state?.player?.handicap;

    const automatic =
      typeof hc === "number" &&
      Number.isFinite(hc);

    const manual =
      usesHandicap() &&
      (
        identity === "guest" ||
        (
          state?.player &&
          !automatic
        )
      );

    const hcStatus =
      extras.querySelector(
        '[data-role="handicap-status"]'
      );

    hcStatus.hidden =
      !usesHandicap() ||
      identity === "guest";

    hcStatus.textContent =
      automatic
        ? "TeeRadar handicap: " +
            handicapText(hc)
        : state?.error
         ? "Could not load handicap. Retry using the round creation button."
          : state?.loading
            ? "Loading TeeRadar handicap…"
            : "No TeeRadar handicap yet.";

    const hcLabel =
      extras.querySelector(
        '[data-role="handicap-label"]'
      );

    hcLabel.hidden = !manual;

    const input =
      hcLabel.querySelector("input");

    if (
      input.value !== slot.manual
    ) {
      input.value = slot.manual;
    }

    extras.hidden =
      !usesHandicap();
  }

    function canCreateGame() {
    const game = window.TeeRadarGameScorecard;

    return (
      typeof game?.create === "function" &&
      game.isEnabled?.() === true
    );
  }

  function creationBlocker() {
    if (
      typeof pendingUpcomingRoundId !== "undefined" &&
      pendingUpcomingRoundId
    ) {
      return "Upcoming shared rounds currently support Stroke Play only.";
    }

    if (
      typeof notesEl !== "undefined" &&
      String(notesEl?.value || "").trim()
    ) {
      return "Notes are not supported in test game rounds yet. Clear the notes or choose Stroke Play.";
    }

    return "";
  }

  // ============================================================
  // RENDER GAME SETUP
  // ============================================================

  function render() {

    const enabled = active();

    form.classList.toggle(
      "tr-game-active",
      enabled
    );

    // Reuse the existing Create round
    // button for the preview.
    // Restore its original state when
    // returning to Stroke Play.

    if (enabled && !wasActive) {

      priorCreateDisabled =
        check.disabled;

    }

    if (enabled) {

            check.textContent = canCreateGame()
        ? originalCreateLabel
        : "Preview game setup";

      check.disabled =
        checking;

    } else if (wasActive) {

      check.textContent =
        originalCreateLabel;

      check.disabled =
        priorCreateDisabled;

    }

    wasActive = enabled;

    $("trGameOptions").hidden =
      !enabled;

    $("trGameCheckWrap").hidden =
      !enabled;

    $("trGameHandicapToggleWrap").hidden =
      !enabled ||
      definition()?.handicap !== "optional";

            $("trGameFormatMessage").textContent =
      enabled
        ? (
            canCreateGame()
              ? ""
              : "Test setup only. No round will be created."
          )
        : "";

    // Stroke Play: restore the original
    // round creation interface.

    if (!enabled) {

      form.classList.toggle(
        "tr-game-course",
        false
      );

      form.classList.toggle(
        "tr-game-nine",
        false
      );

            restoreTee();
restoreNine();

form.classList.toggle(
  "tr-game-named",
  false
);

document
        .querySelectorAll(
          "#namesGrid .tr-game-player"
        )
        .forEach(node => {
          node.hidden = true;
        });

      $("trGameTeams").hidden = true;

      return;
    }

    const token =
      getToken();

    if (token !== profileToken) {

      profiles.clear();

      profileToken =
        token;

      slots.forEach(
        s => {
          s.manual = "";
          s.identity = null;
        }
      );

    }

    if (lastCount > count()) {

      for (
        let i = count();
        i < 4;
        i++
      ) {

        Object.assign(
          slots[i],
          {
            identity: null,
            manual: "",
            team: ""
          }
        );

      }
    }

    lastCount = count();

    courseStatus();

    for (
      let i = 0;
      i < count();
      i++
    ) {

      const wrap =
        namesGrid.children[i];

      if (wrap) {
        playerExtras(i, wrap);
      }

    }

    renderTeams();
  }

  function safeRender() {

    try {

      render();

    } catch (err) {

      console.error(
        "Game preview render:",
        err
      );

    }
  }

  function refresh() {

    invalidate();
    safeRender();

  }

  // ============================================================
  // VALIDATE GAME SETUP PAYLOAD
  // ============================================================

  function validatedPayload() {

    if (validatedSelection !== undefined) {
  if (
    !validatedSelection ||
    typeof selectedValidatedLayout === "undefined" ||
    selectedValidatedLayout !== validatedSelection ||
    String(validatedSelection.course_id) !== String(courseId) ||
    Number(validatedSelection.holes) !== Number(holesEl.value) ||
    String(validatedSelection.nine_loop || "front") !== loop()
  ) {
    throw new Error(
      "Confirm the course, playing order and tee before creating this round."
    );
  }
}

  if (!active()) {

    throw new Error(
      "Select a game format."
    );

  }

  if (layoutPending) {

    throw new Error(
      "Wait for the course layout to finish updating."
    );

  }

  if (
    JSON.stringify(namedLayout) !==
    JSON.stringify(currentNamedLayout())
  ) {

    syncGameCourse();

    throw new Error(
      "Course layout changed. Wait for the new course data."
    );

  }

    if (
      !(
        definition().allowedPlayers || []
      ).includes(count())
    ) {

      throw new Error(
        definition().name +
        " requires " +
        definition().allowedPlayers.join(" or ") +
        " players."
      );

    }

    if (
      !course ||
      !courseId ||
      courseLoading ||
      courseEl.value.trim() !==
        selectedCourseLabel ||
      stateEl.value !==
        selectedCourseState
    ) {

      throw new Error(
        "Select a course with loaded game data."
      );

    }

    if (
      Number(holesEl.value) >
      Number(course.num_holes)
    ) {

      throw new Error(
        "Select 9 holes for this course."
      );

    }

        if (
      fixedNine &&
      Number(holesEl.value) !== 9
    ) {

      throw new Error(
        "Select 9 holes for this saved layout, or choose the full course."
      );

    }

    if (!loop()) {

      throw new Error(
        "Select front or back 9."
      );

    }

    if (
      isFixed() &&
      !validTeams(
        slots
          .slice(0, count())
          .map(s => s.team)
      )
    ) {

      throw new Error(
        "Choose valid teams or tap Randomise."
      );

    }

    const allowedTees =
      new Set(
        ratingOptions().map(
          t => t.value
        )
      );

    if (
      !allowedTees.has(sharedTee)
    ) {

      throw new Error(
        "Select a tee and rating using the existing Tee colour field."
      );

    }

    const [
      teeId,
      ratingCategory
    ] = JSON.parse(sharedTee);

    const players = [];

    for (
      let i = 0;
      i < count();
      i++
    ) {

      const identity =
        identityFor(i);

      const slot =
        slots[i];

      const player = {

        user_id:
          i === 0 ||
          identity === "guest"
            ? null
            : Number(identity),

        player_name:
          nameFor(i)

      };

      if (
        identity === "guest" &&
        !String(
          playerNames[i] || ""
        ).trim()
      ) {

        throw new Error(
          "Enter a name for Player " +
          (i + 1) +
          "."
        );

      }

      // ========================================================
      // HANDICAP VALIDATION
      // ========================================================

      if (usesHandicap()) {

        const automatic =
          profiles
            .get(identity)
            ?.player
            ?.handicap;

        const needsManual =
          identity === "guest" ||
          profiles
            .get(identity)
            ?.player
            ?.requires_manual_handicap;

        if (
          identity !== "guest" &&
          profiles.get(identity)?.error
        ) {

          profiles.delete(identity);

          requestProfile(identity);

          safeRender();

          throw new Error(
            "Retrying handicap for " +
            nameFor(i) +
            ". Please check again when it loads."
          );

        }

        if (
          identity !== "guest" &&
          !profiles.get(identity)?.player
        ) {

          throw new Error(
            "Wait for " +
            nameFor(i) +
            "'s TeeRadar handicap to load."
          );

        }

        if (
          needsManual &&
          !(
            typeof automatic === "number" &&
            Number.isFinite(automatic)
          )
        ) {

          const h =
            Number(slot.manual);

          if (
            !slot.manual.trim() ||
            !Number.isFinite(h) ||
            h < -20 ||
            h > 54
          ) {

            throw new Error(
              "Enter " +
              nameFor(i) +
              "'s handicap (-20 to 54; use a negative number for a plus handicap)."
            );

          }

          player.handicap = h;
        }
      }

      // Initial preview uses the existing
      // round-level tee selection for
      // all players.

      player.tee_id =
        teeId;

      player.rating_category =
        ratingCategory;

      if (isFixed()) {

        player.team_number =
          Number(slot.team);

      }

      players.push(player);
    }

    return {

      format:
        format(),

      holes:
        Number(holesEl.value),

      use_handicap:
        usesHandicap(),

      course_id:
        courseId,

      tee_id:
        players[0].tee_id,

      rating_category:
        players[0].rating_category,

      nine_loop:
        loop(),

      players

    };
  }

  // ============================================================
  // DISPLAY PREVIEW RESULTS
  // ============================================================

  function displayResult(data) {

    const complete =
      data.setup_complete === true &&
      data.course_setup_complete === true &&
      data.handicap_setup_complete === true &&
      (
        !isFixed() ||
        data.team_setup_complete === true
      );

    result.replaceChildren(
      el(
        "strong",
        complete
          ? "Game setup ready — preview only"
          : "Setup needs attention"
      )
    );

    for (
      const p of data.players || []
    ) {

      const parts = [
        p.player_name,
        p.tee_name
      ];

      if (
        p.team_number != null
      ) {

        parts.push(
          "Team " +
          p.team_number
        );

      }

      if (
        p.handicap_snapshot != null
      ) {

        parts.push(
          "Handicap " +
          handicapText(
            p.handicap_snapshot
          )
        );

      }

      if (
        p.playing_handicap != null
      ) {

        parts.push(
          "Playing " +
          handicapText(
            p.playing_handicap
          )
        );

      }

      if (
        p.match_play_handicap != null
      ) {

        parts.push(
          "Match " +
          handicapText(
            p.match_play_handicap
          )
        );

      }

      if (
        p.requires_manual_handicap
      ) {

        parts.push(
          "Handicap required"
        );

      }

      if (
        p.handicap_calculation ===
        "unadjusted"
      ) {

        parts.push(
          "Unadjusted handicap"
        );

      }

      result.append(
        el(
          "p",
          parts
            .filter(Boolean)
            .join(" · ")
        )
      );

    }

    for (
      const team of data.teams || []
    ) {

      const hc =
        team.team_handicap;

      if (hc != null) {

        result.append(
          el(
            "p",
            "Team " +
            team.team_number +
            " handicap: " +
            handicapText(hc)
          )
        );

      }
    }

    for (
      const error of
        data.team_setup_errors || []
    ) {

      result.append(
        el(
          "p",
          String(error)
        )
      );

    }

        result.append(
      el(
        "p",
        canCreateGame()
          ? "Nothing has been saved. Check the setup and try again."
          : "Nothing has been saved. Live game scoring is not enabled.",
        "muted"
      )
    );
  }

  // ============================================================
  // SUBMIT GAME SETUP PREVIEW
  // ============================================================

    async function preview() {
    if (checking || !active()) return;

    const live = canCreateGame();

    if (live) {
      const blocked = creationBlocker();

      if (blocked) {
        message(blocked);
        return;
      }
    }

    let payload;

    try {
      payload = validatedPayload();

    } catch (err) {
      message(err.message);
      return;
    }

    const at = revision;
    const state = stateEl.value;
    const token = getToken();

    const unchanged = () =>
      revision === at &&
      active() &&
      stateEl.value === state &&
      getToken() === token;

    checking = true;
    check.disabled = true;

    message("Checking game setup…");

    try {
      const data = await api(
        "/api/game-scoring/preview",
        {
          method: "POST",
          body: JSON.stringify(payload)
        }
      );

      // Prevent creation if the setup changed
      // while validation was running.

      if (!unchanged()) return;

      if (!data?.ok || data.preview_only !== true) {
        throw new Error(
          "Unexpected game preview response."
        );
      }

      // Create only after successful validation
      // and confirmation of test account access.

      if (
        live &&
        canCreateGame() &&
        data.setup_complete === true
      ) {
        const blocked = creationBlocker();

        if (blocked) {
          message(blocked);
          return;
        }

        message("Creating round…");

        const created =
          await window.TeeRadarGameScorecard.create(
            {
              ...payload,
              state
            },
            () =>
              unchanged() &&
              canCreateGame() &&
              !creationBlocker()
          );

        if (created) {
          result.replaceChildren();

        } else if (unchanged()) {
          const blockedNow = creationBlocker();

          if (blockedNow) {
            message(blockedNow);

          } else {
            displayResult(data);
          }
        }

      } else {

        // Incomplete setups and unauthorised
        // accounts remain preview-only.

        displayResult(data);
      }

    } catch (err) {

      if (unchanged()) {
        message(errorText(err));
      }

    } finally {

      checking = false;

      safeRender();

    }
  }

  // ============================================================
  // INTEGRATION WITH EXISTING MY ROUNDS PAGE
  // ============================================================

  window.TeeRadarGamePreview = {

    refreshPlayers() {

      refresh();

    },

     validatedLayoutSelected(order, teeValue = "") {
  chooseCourse(
    order?.course_id || null,
    Boolean(order),
    order || null,
    teeValue
  );
},
        courseSelected() {

      chooseCourse(
        selectedGolfApiCourseId,
        true
      );

    },

    // Called after the existing
    // tee/layout refresh completes.

    syncCourseControls() {

  layoutPending = false;

  if (active()) {

    syncGameCourse(
      !course &&
      !courseLoading &&
      !courseError
    );

  }

},

    // Prevent alternative games from
    // accidentally creating legacy rounds.

    blocksCreation() {

      return (
        formats.has(format()) &&
        format() !== "stroke_play"
      );

    }

  };

  // ============================================================
  // GAME MODE CHANGE
  // ============================================================

  formatSelect.addEventListener(
    "change",
    () => {

      slots.forEach(
        s => {
          s.team = "";
        }
      );

      useHandicap.checked = false;

      refresh();

         if (active()) {

  syncGameCourse(
    !course && !courseLoading
  );

}
    }
  );

  // ============================================================
  // SETUP CHANGE LISTENERS
  // ============================================================

  useHandicap.addEventListener(
    "change",
    refresh
  );

  nine.addEventListener(
    "change",
    () => {

      if (active()) {
        refresh();
      }

    }
  );

  teeSelect.addEventListener(
    "change",
    event => {

      if (!active()) return;

      // Do not allow preview-only tee
      // values to change the existing
      // live scorecard tee state.

      event.stopImmediatePropagation();

      sharedTee =
        teeSelect.value;

      refresh();

    },
    true
  );

  function layoutChanged() {

  if (
    courseSelectionConfirmed &&
    !selectedDirectoryId
  ) {

    layoutPending = true;

    courseRequest++;
    courseLoading = false;

  }

  if (active()) {
    refresh();
  }

}

holesEl.addEventListener(
  "change",
  layoutChanged
);

for (const id of [
  "nineSingle",
  "nineFront",
  "nineBack"
]) {

  $(id)?.addEventListener(
    "change",
    layoutChanged
  );

}

  courseEl.addEventListener(
    "input",
    () => {
      chooseCourse(null);
    }
  );

  stateEl.addEventListener(
    "change",
    () => {
      chooseCourse(null);
    }
  );

  $("trGameRandomise")
    .addEventListener(
      "click",
      randomise
    );

  $("trGameRetryCourse")
  .addEventListener(
    "click",
    () => syncGameCourse(true)
  );

  // ============================================================
  // EXISTING CREATE ROUND BUTTON
  // ============================================================

    check.addEventListener(
    "click",
    event => {

      // Standard Stroke Play continues using
      // its original round creation handler.

      if (!checking && !active()) return;

      event.preventDefault();

      event.stopImmediatePropagation();

      // Prevent duplicate creation while
      // another game is being validated.

      if (!checking) {
        void preview();
      }

    },
    true
  );

  $("openStartRoundBtn")
    ?.addEventListener(
      "click",
      refresh
    );

  // ============================================================
  // LOAD AVAILABLE GAME FORMATS
  // ============================================================

  (async () => {

    try {

      if (!getToken()) return;

      const data = await api(
        "/api/game-scoring/formats",
        {
          cache: "no-store"
        }
      );

      if (
        !data?.ok ||
        !Array.isArray(data.formats)
      ) {

        return;

      }

      for (
        const f of data.formats
      ) {

        if (
          typeof f?.format === "string" &&
          typeof f.name === "string"
        ) {

          formats.set(
            f.format,
            f
          );

        }

      }

      if (
        !formats.has("stroke_play") ||
        formats.size < 2
      ) {

        return;

      }

      syncValidatedGameModes();

      $("trGameFormatWrap").hidden =
        false;

      safeRender();

    } catch (err) {

      // If the new backend API is
      // unavailable, leave normal
      // Stroke Play untouched.

      console.warn(
        "Game preview unavailable:",
        err?.message || err
      );

    }

  })();

})();
