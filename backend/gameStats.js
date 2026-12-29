// backend/gameStats.js
// Read-only individual performance adapter.

export function normaliseIndividualGame(row) {
  const count = Number(row.holes_count);

  if (
    !row.finished_at ||
    ![9, 18].includes(count) ||
    ![
      "stableford",
      "net_stroke_play",
      "match_play"
    ].includes(row.game_format)
  ) return null;

  // Only individual 1 vs 1 Match Play.

  if (row.game_format === "match_play") {
    const teams = (row.game_players || [])
      .map(p => Number(p.team_number))
      .sort((a, b) => a - b);

    if (
      teams.length !== 2 ||
      teams[0] !== 1 ||
      teams[1] !== 2
    ) return null;
  }

  const snapshot = row.snapshot || {};

  const saved = new Map(
    (row.saved_holes || []).map(h => [
      Number(h.hole_number),
      h
    ])
  );

  const holes = Array.from(
    { length: count },
    (_, i) => {
      const n = i + 1;

      const h = saved.get(n);
      const score = h?.score;
      const par = snapshot.pars?.[i];

      const valid =
        h?.complete === true &&
        score?.picked_up !== true &&
        Number.isInteger(score?.gross_strokes) &&
        score.gross_strokes >= 1 &&
        score.gross_strokes <= 99;

      const shots = valid
        ? score.gross_strokes
        : null;

      const putts =
        valid &&
        Number.isInteger(score.putts) &&
        score.putts >= 0 &&
        score.putts <= shots
          ? score.putts
          : null;

      return {
        hole:
          count === 9 &&
          row.nine_loop === "back"
            ? n + 9
            : n,

        par:
          Number.isInteger(par) && par > 0
            ? par
            : null,

        shots,
        putts,

        picked_up:
          h?.complete === true &&
          score?.picked_up === true
      };
    }
  );

  const played = holes.filter(
    h => h.shots !== null
  );

  const validPar = played.every(
    h => h.par !== null
  );

  return {
    id: row.id,

    course: row.course,
    state: row.state,

    game_format: row.game_format,

    created_at: row.created_at,
    finished_at: row.finished_at,

    holes_count: count,
    holes,

    holes_entered: played.length,

    total_score: played.reduce(
      (s, h) => s + h.shots,
      0
    ),

    total_par: validPar
      ? played.reduce(
          (s, h) => s + h.par,
          0
        )
      : null,

    course_rating:
      snapshot.course_rating ?? null,

    slope_rating:
      snapshot.slope_rating ?? null,

    handicap_eligible:
      played.length === count &&
      validPar
  };
}

// ============================================================
// LOAD COMPLETED INDIVIDUAL GAMES
// ============================================================

export async function getFinishedIndividualGames(
  db,
  userId
) {
  const id = Number(userId);

    // Allow all registered users when game formats are enabled.
  // Retain the optional test-account restriction.

  const testUserId = String(
    process.env.GAME_ROUND_TEST_USER_ID ?? ""
  ).trim();

  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    process.env.GAME_FORMATS_ENABLED !== "true" ||
    (testUserId && id !== Number(testUserId))
  ) return [];

  const { rows } = await db.query(
    `SELECT
       r.id,
       r.course,
       r.state,
       r.holes AS holes_count,
       r.nine_loop,
       r.created_at,
       r.finished_at,
       g.game_format,

       p.settings_json->'course_snapshot'
         AS snapshot,

       (
         SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'team_number',
               gp.team_number
             )
           ),
           '[]'::jsonb
         )
         FROM round_game_players gp
         WHERE gp.round_id = r.id
       ) AS game_players,

       (
         SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'hole_number',
               h.hole_number,

               'complete',
               h.hole_game_data->'complete',

               'score',
               h.player_game_data->p.player_number::text

             ) ORDER BY h.hole_number
           ),
           '[]'::jsonb
         )
         FROM round_game_holes h
         WHERE h.round_id = r.id
       ) AS saved_holes

     FROM rounds r

     JOIN round_games g
       ON g.round_id = r.id

     JOIN round_game_players p
       ON p.round_id = r.id
       AND p.user_id = $1

          WHERE r.finished_at IS NOT NULL
       AND r.linked_master_round_id IS NULL

         AND NOT EXISTS (
    SELECT 1
    FROM round_user_exclusions e
    WHERE e.round_id = r.id
      AND e.user_id = $1
  )

       AND g.game_format IN (
         'stableford',
         'net_stroke_play',
         'match_play'
       )

     ORDER BY
       r.created_at DESC,
       r.id DESC`,
    [id]
  );

  return rows
    .map(normaliseIndividualGame)
    .filter(Boolean);
}
