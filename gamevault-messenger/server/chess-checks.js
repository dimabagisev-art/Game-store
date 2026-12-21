// A receipt confirms server processing. It must never reveal whether the
// opponent was reported, or disclose a score, a decision or a moderator note.
import { MIN_DECISIONS } from './chess-fair-profile.js';
import { HttpError } from './util.js';

const rankedResult=`g.rated=1 AND g.black_id IS NOT NULL AND g.state='finished'
  AND g.result<>'*' AND (g.white_id=? OR g.black_id=?)`;

function status(row) {
  // A later manual recheck must not reveal itself to either player.
  if(row.finished) return row.scored?'done':'short';
  if(row.requested>row.completed) return row.failures?'retry':'pending';
  return 'unavailable';
}

export async function checkStatuses(db,uid,ids) {
  if(!ids.length) return new Map();
  const rows=await db.all(`SELECT g.id,j.requested,j.completed,j.failures,f.finished,
      CASE WHEN f.priority IS NULL THEN 0 ELSE 1 END AS scored
    FROM chess_games g LEFT JOIN chess_fair_jobs j ON j.game_id=g.id
    LEFT JOIN chess_fair_reports f ON f.game_id=g.id AND f.player_id=?
    WHERE ${rankedResult} AND g.id IN (${ids.map(()=>'?').join(',')})`,
    [uid,uid,uid,...ids]);
  return new Map(rows.map(row=>[row.id,status(row)]));
}

export async function checkStatus(db,uid,id) {
  const result=(await checkStatuses(db,uid,[id])).get(id);
  if(!result) throw new HttpError(404,'Партия не найдена.');
  return result;
}

// The normal case list, full report endpoints and write routes still exclude
// participants. This view is scoped to games.view and the caller's own
// completed rated games. Return game-level automated signals only, without
// case ids, human reports, raw activity, other games or enforcement details.
export async function myGameChecks(db,uid) {
  const rows=await db.all(`WITH mine AS (
      SELECT g.id, g.updated_at, g.pace, g.white_id, g.black_id
      FROM chess_games g WHERE ${rankedResult}
      ORDER BY g.updated_at DESC,g.id DESC LIMIT 20
    )
    SELECT m.updated_at,m.pace,w.username AS white,b.username AS black,
      j.requested,j.completed,j.failures,
      fw.checked_at AS white_at,fb.checked_at AS black_at,
      fw.summary AS white_stats,fb.summary AS black_stats,
      cw.signal AS white_signal,cb.signal AS black_signal
    FROM mine m
    JOIN users w ON w.id=m.white_id JOIN users b ON b.id=m.black_id
    LEFT JOIN chess_fair_jobs j ON j.game_id=m.id
    LEFT JOIN chess_fair_reports fw ON fw.game_id=m.id AND fw.player_id=m.white_id AND fw.finished=1
    LEFT JOIN chess_fair_reports fb ON fb.game_id=m.id AND fb.player_id=m.black_id AND fb.finished=1
    LEFT JOIN chess_cases cw ON cw.game_id=m.id AND cw.player_id=m.white_id
    LEFT JOIN chess_cases cb ON cb.game_id=m.id AND cb.player_id=m.black_id
    ORDER BY m.updated_at DESC,m.id DESC`,[uid,uid]);
  return rows.map(row=>{
    const ready=!!(row.white_at && row.black_at);
    const signals={};
    for(const key of [row.white_signal,row.black_signal]) {
      if(['focus','illegal','timing','fair'].includes(key)) signals[key]=(signals[key]||0)+1;
    }
    const decisions=ready?[row.white_stats,row.black_stats].map(s=>JSON.parse(s).n):[];
    return {at:row.updated_at,pace:row.pace,white:row.white,black:row.black,
      status:status({...row,finished:ready,scored:decisions.some(n=>n>=MIN_DECISIONS)}),
      checked:ready?[row.white_at,row.black_at].sort().at(-1):null,
      reports:Number(!!row.white_at)+Number(!!row.black_at),decisions,signals,minimum:MIN_DECISIONS};
  });
}
