/* INITIAL Dink — Application Logic
   All game state, matchmaking, rendering, and event wiring lives here.
   Search for function names to jump to any feature.
*/

// ── STATE ──────────────────────────────────────────────────────────────────────
var S={players:[],courts:[],numCourts:2,queue:[],matchHistory:[],sessionHistory:[],currentSession:[],sessionStart:Date.now(),partnerHistory:{},opponentHistory:{},totalMatches:0,timers:{},courtUsage:{},liveScores:{},isolationGroups:[],flexPool:[],isolationRounds:2,roundCounter:0,strictNoRepeatTeammates:true,partnerLastRound:{},challengeList:[],guestPlayers:{}};

// ── THEME SYSTEM ─────────────────────────────────────────────────────────────
// Two modes: 'dark' (red & black, default) and 'light' (navy & white).
// CSS handles almost everything via variables on body.light-mode, but the
// SVG court-drawing functions build raw markup strings that can't reference
// CSS variables, so they call this helper to get the correct accent hex.
var currentTheme='dark';
function isLightMode(){return currentTheme==='light'}
function courtAccent(){return isLightMode()?'#0a2f6b':'#e8001c'}      // line/border accent
function courtAccentSoft(){return isLightMode()?'rgba(10,47,107,0.3)':'rgba(232,0,28,0.3)'}
function courtDark(){return isLightMode()?'#0a2f6b':'#1a1a1a'}        // player circle / net fill
function courtPostFill(){return isLightMode()?'#3a5680':'#333'}       // net post caps
function courtPostStroke(){return isLightMode()?'#7188a8':'#555'}     // net post stroke
function courtCardText(){return isLightMode()?'#0f1f3d':'#111'}       // name card text

function applyTheme(theme){
  currentTheme=theme;
  document.body.classList.toggle('light-mode', theme==='light');
  var toggle=document.getElementById('theme-toggle-btn');
  if(toggle)toggle.innerHTML=theme==='light'?'&#9728; Light Mode':'&#127769; Dark Mode';
  try{localStorage.setItem('initialdink_theme', theme)}catch(e){}
  renderAll();
}
function toggleTheme(){
  applyTheme(currentTheme==='light'?'dark':'light');
}
function loadTheme(){
  var saved='dark';
  try{saved=localStorage.getItem('initialdink_theme')||'dark'}catch(e){}
  currentTheme=saved;
  document.body.classList.toggle('light-mode', saved==='light');
  var toggle=document.getElementById('theme-toggle-btn');
  if(toggle)toggle.innerHTML=saved==='light'?'&#9728; Light Mode':'&#127769; Dark Mode';
}

var selectedSkill='intermediate';
var pendingWin={courtIdx:null};
var challengeState={courtId:null,selected:[]};

function uid(){return 'p'+Date.now()+Math.random().toString(36).slice(2,6)}
function mid(){return 'm'+Date.now()+Math.random().toString(36).slice(2,6)}
function getP(id){return S.players.find(function(p){return p.id===id})||S.guestPlayers[id]}
function pad(n){return n.toString().padStart(2,'0')}
function pad3(n){return n.toString().padStart(3,'0')}
function skillTag(s){return '<span class="skill-tag '+s+'">'+s.slice(0,3).toUpperCase()+'</span>'}
function fmtDate(ts){var d=new Date(ts);return d.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}
function fmtTime(ts){var d=new Date(ts);return d.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',hour12:true})}
function pKey(a,b){return [a,b].sort().join('::')}

// ── MATCHMAKING ────────────────────────────────────────────────────────────────
function playingIds(){var ids=[];S.courts.forEach(function(c){if(c.match)ids=ids.concat(c.match.teamA,c.match.teamB)});return ids}
function availableQueue(){var pl=playingIds();return S.queue.filter(function(id){return pl.indexOf(id)===-1})}
function getPS(a,b){return S.partnerHistory[pKey(a,b)]||0}
function getOS(a,b){return S.opponentHistory[pKey(a,b)]||0}

// ── IMPROVED MATCHMAKING: separates winners/losers individually ────────────────
// winnerPool and loserPool store individual IDs, NOT pairs.
// Matchmaking mixes them to avoid repeat teammates.

function validateQueue(){
  // Queue integrity: remove duplicates and ghost players
  var seen={};
  S.queue=S.queue.filter(function(id){
    var p=getP(id);
    if(!p||seen[id])return false;
    seen[id]=true;return true;
  });
  // Remove anyone currently playing from queue
  var pl=playingIds();
  S.queue=S.queue.filter(function(id){return pl.indexOf(id)===-1});
}

// ── MATCH ISOLATION SYSTEM ──────────────────────────────────────────────────
// Every completed match creates an isolation group: those 4 players cannot
// be teammates OR opponents again until `isolationRounds` rounds have passed.
function isIsolated(a,b){
  for(var i=0;i<S.isolationGroups.length;i++){
    var g=S.isolationGroups[i];
    if(g.expired)continue;
    if(g.players.indexOf(a)>-1 && g.players.indexOf(b)>-1)return true;
  }
  return false;
}
function expireOldIsolationGroups(){
  S.isolationGroups.forEach(function(g){
    if(S.roundCounter - g.createdRound >= S.isolationRounds) g.expired=true;
  });
  // Cleanup fully expired groups beyond a safety buffer to avoid unbounded growth
  S.isolationGroups = S.isolationGroups.filter(function(g){
    return (S.roundCounter - g.createdRound) < (S.isolationRounds + 5);
  });
}
function getWaitMinutes(id){
  var p=getP(id);if(!p||!p.waitSince)return 0;
  return Math.floor((Date.now()-p.waitSince)/60000);
}

// ── MATCH QUALITY SCORE ────────────────────────────────────────────────────
// Higher score = better matchup. Built per the scoring spec:
//  +100 never been teammates / +100 never been opponents
//  +50 different courts / +50 balanced wait time
//  -1000 if isolated as teammates last match / -1000 if isolated as opponents
function matchQualityScore(a1,a2,b1,b2){
  var score=0;
  // Teammate history — penalty scales harder in strict mode for fallback ranking
  var teamPenalty = S.strictNoRepeatTeammates ? 60 : 30;
  if(getPS(a1,a2)===0) score+=100; else score-=getPS(a1,a2)*teamPenalty;
  if(getPS(b1,b2)===0) score+=100; else score-=getPS(b1,b2)*teamPenalty;
  // Opponent history
  [[a1,b1],[a1,b2],[a2,b1],[a2,b2]].forEach(function(pair){
    if(getOS(pair[0],pair[1])===0) score+=25; else score-=getOS(pair[0],pair[1])*8;
  });
  // Isolation hard rules (most recent match) — heavy penalty, near-exclusion
  if(isIsolated(a1,a2)) score-=1000;
  if(isIsolated(b1,b2)) score-=1000;
  [[a1,b1],[a1,b2],[a2,b1],[a2,b2]].forEach(function(pair){
    if(isIsolated(pair[0],pair[1])) score-=1000;
  });
  // Different-court bonus (last court played)
  var pA1=getP(a1),pA2=getP(a2),pB1=getP(b1),pB2=getP(b2);
  var lastCourts=[pA1&&pA1.lastCourt,pA2&&pA2.lastCourt,pB1&&pB1.lastCourt,pB2&&pB2.lastCourt];
  var uniqueCourts={};lastCourts.forEach(function(c){if(c)uniqueCourts[c]=true});
  score += Object.keys(uniqueCourts).length * 12; // up to +50ish if all different
  // Balanced wait time bonus
  var waits=[getWaitMinutes(a1),getWaitMinutes(a2),getWaitMinutes(b1),getWaitMinutes(b2)];
  var maxW=Math.max.apply(null,waits), minW=Math.min.apply(null,waits);
  if(maxW-minW<=3) score+=50;
  // Games-played balance (small tiebreaker)
  var gamesBalance=Math.abs(((pA1?pA1.played:0)+(pA2?pA2.played:0))-((pB1?pB1.played:0)+(pB2?pB2.played:0)));
  score -= gamesBalance*2;
  return score;
}

function partnerStaleness(a,b){
  // Higher = teamed together longer ago (or never). Used to rank fallback repeats.
  var lastRound=S.partnerLastRound[pKey(a,b)];
  if(!lastRound) return 99999;
  return S.roundCounter - lastRound;
}

function havePartneredThisSession(a,b){
  return getPS(a,b)>0;
}

// Core search: scans a given candidate list for the best unique-partner match
// and the best fallback (repeat-allowed) match. Returns both so callers can
// decide whether to widen the search before accepting a repeat.
function searchForMatch(candidates){
  var bestMatch=null,bestScore=-Infinity;
  var bestRepeatMatch=null,bestRepeatScore=-Infinity;
  var emergencyMatch=null,emergencyScore=-Infinity;

  for(var i=0;i<candidates.length;i++){
    for(var j=i+1;j<candidates.length;j++){
      for(var k=j+1;k<candidates.length;k++){
        for(var l=k+1;l<candidates.length;l++){
          var four=[candidates[i],candidates[j],candidates[k],candidates[l]];
          var splits=[
            {teamA:[four[0],four[1]],teamB:[four[2],four[3]]},
            {teamA:[four[0],four[2]],teamB:[four[1],four[3]]},
            {teamA:[four[0],four[3]],teamB:[four[1],four[2]]}
          ];
          splits.forEach(function(s){
            var a1=s.teamA[0],a2=s.teamA[1],b1=s.teamB[0],b2=s.teamB[1];
            var sc=matchQualityScore(a1,a2,b1,b2);
            var hasRepeatTeammate = havePartneredThisSession(a1,a2) || havePartneredThisSession(b1,b2);
            var hasIsolation = sc<=-1000;

            if(sc>emergencyScore){emergencyScore=sc;emergencyMatch={teamA:s.teamA,teamB:s.teamB,ids:four}}
            if(hasIsolation)return;

            if(!hasRepeatTeammate){
              if(sc>bestScore){bestScore=sc;bestMatch={teamA:s.teamA,teamB:s.teamB,ids:four}}
            } else {
              var staleness = Math.min(partnerStaleness(a1,a2), partnerStaleness(b1,b2));
              var pairCount = Math.max(getPS(a1,a2), getPS(b1,b2));
              var fallbackRank = sc + staleness*5 - pairCount*15;
              if(fallbackRank>bestRepeatScore){bestRepeatScore=fallbackRank;bestRepeatMatch={teamA:s.teamA,teamB:s.teamB,ids:four}}
            }
          });
        }
      }
    }
  }
  return {bestMatch:bestMatch, bestRepeatMatch:bestRepeatMatch, emergencyMatch:emergencyMatch};
}

function pickNextFour(){
  return pickNextFourFromPool(availableQueue(), true);
}

// silent=false (default) shows toasts on fallback/emergency matches, exactly
// like the original behavior. Used internally for the "Next Up" sidebar
// preview with silent=false omitted (no pool arg) calls availableQueue();
// passing a custom pool lets renderCourts() simulate multiple courts in a
// row without each one popping a toast or touching the real queue.
// skipValidation=true is used during multi-court preview simulation so
// validateQueue()/expireOldIsolationGroups() run once per render instead
// of once per idle court — those calls don't need to repeat against the
// same unchanged state multiple times in a row.
function pickNextFourFromPool(pool, showToasts, skipValidation){
  if(!skipValidation){
    validateQueue();
    expireOldIsolationGroups();
  }
  var avail=pool;if(avail.length<4)return null;

  // Sort candidates by longest wait first so fairness is baked into the candidate pool
  var sorted=avail.slice().sort(function(a,b){return getWaitMinutes(b)-getWaitMinutes(a)});

  // ── PASS 1: search a focused pool (longest-waiting players) first — fast & fair ──
  var initialPoolSize = S.strictNoRepeatTeammates ? Math.min(sorted.length,14) : Math.min(sorted.length,8);
  var result = searchForMatch(sorted.slice(0,initialPoolSize));

  // Priority 1: a match where NOBODY repeats a teammate, found in the focused pool
  if(result.bestMatch) return result.bestMatch;

  // ── PASS 2: STRICT MODE SAFETY NET ──
  // The focused pool (longest-waiting players) failed to produce a unique-partner
  // match — this happens when a small group of players keep finishing together
  // and getting trapped in their own wait-time bubble. Before allowing a repeat,
  // widen the search to the ENTIRE available queue so players are pulled in from
  // outside the "longest waiting" cluster to break up the repeat group.
  if(S.strictNoRepeatTeammates && sorted.length>initialPoolSize){
    var fullResult = searchForMatch(sorted); // search everyone available
    if(fullResult.bestMatch) return fullResult.bestMatch;
    // Still nothing unique even with the full queue — combinations are genuinely exhausted
    if(fullResult.bestRepeatMatch){
      if(showToasts)toast('Unique teammate combinations exhausted. Lowest-conflict repeat allowed.');
      return fullResult.bestRepeatMatch;
    }
    if(fullResult.emergencyMatch){
      if(showToasts)toast('Limited player pool detected. Repeat matchup allowed.');
      return fullResult.emergencyMatch;
    }
  }

  // Strict mode exhausted all unique combos even after widening — try fallback repeat
  if(S.strictNoRepeatTeammates){
    if(result.bestRepeatMatch){
      if(showToasts)toast('Unique teammate combinations exhausted. Lowest-conflict repeat allowed.');
      return result.bestRepeatMatch;
    }
  } else {
    // Strict mode OFF — repeat teammates are acceptable by design, already scored via penalty
    if(result.bestRepeatMatch) return result.bestRepeatMatch;
  }

  // Last resort: pool too small for anything else, even isolated pairs
  if(result.emergencyMatch){
    if(showToasts)toast('Limited player pool detected. Repeat matchup allowed.');
    return result.emergencyMatch;
  }
  return null;
}

function assignCourt(idx){
  var court=S.courts[idx];if(!court||court.match)return false;
  if(court.heldOpen)return false; // Admin chose to leave this court idle
  var result=pickNextFour();if(!result)return false;
  result.ids.forEach(function(id){var i=S.queue.indexOf(id);if(i>-1)S.queue.splice(i,1)});
  court.match={teamA:result.teamA,teamB:result.teamB,isChallenge:false};
  court.startTime=Date.now();
  S.liveScores[court.id]={a:0,b:0};
  result.ids.forEach(function(id){var p=getP(id);if(p){p.status='playing';}});
  startTimer(idx);return true;
}

function assignAll(){S.courts.forEach(function(_,i){assignCourt(i)});renderAll();toast('Courts filled!')}

// ── SCORE MODAL ────────────────────────────────────────────────────────────────
function openScoreModal(courtIdx,preWinner){
  // Skip the modal entirely — use live scores and record the win directly
  if(preWinner){
    recordWinDirect(courtIdx, preWinner);
  }
  // If called without a winner (e.g. from End Game modal), do nothing extra
}

function recordWinDirect(courtIdx, winner){
  var court=S.courts[courtIdx];if(!court||!court.match)return;
  var ls=S.liveScores[court.id]||{a:0,b:0};
  var sA=ls.a, sB=ls.b;
  var pendingWinIdx=courtIdx;
  recordWinCore(courtIdx, winner, sA, sB);
}

function recordWin(winner){
  document.getElementById('score-modal').classList.add('hidden');
  var courtIdx=pendingWin.courtIdx;
  var court=S.courts[courtIdx];if(!court||!court.match)return;
  var sA=parseInt(document.getElementById('sm-score-a').value)||0;
  var sB=parseInt(document.getElementById('sm-score-b').value)||0;
  recordWinCore(courtIdx, winner, sA, sB);
}

function recordWinCore(courtIdx, winner, sA, sB){
  var court=S.courts[courtIdx];if(!court||!court.match)return;
  var teamA=court.match.teamA,teamB=court.match.teamB;
  var winners=winner==='A'?teamA:teamB,losers=winner==='A'?teamB:teamA;
  var wScore=winner==='A'?sA:sB,lScore=winner==='A'?sB:sA;
  var duration=court.startTime?Math.floor((Date.now()-court.startTime)/60000):0;
  var allFour=teamA.concat(teamB);
  winners.forEach(function(id){var p=getP(id);if(!p)return;p.wins++;p.played++;p.streak=Math.max(0,p.streak)+1;if(p.streak>p.bestStreak)p.bestStreak=p.streak;p.status='waiting';p.lastResult='won';p.totalPts=(p.totalPts||0)+wScore;p.lastCourt=court.id;p.waitSince=Date.now()});
  losers.forEach(function(id){var p=getP(id);if(!p)return;p.losses++;p.played++;p.streak=Math.min(0,p.streak)-1;p.status='waiting';p.lastResult='lost';p.totalPts=(p.totalPts||0)+lScore;p.lastCourt=court.id;p.waitSince=Date.now()});
  S.partnerHistory[pKey(winners[0],winners[1])]=(S.partnerHistory[pKey(winners[0],winners[1])]||0)+1;
  S.partnerHistory[pKey(losers[0],losers[1])]=(S.partnerHistory[pKey(losers[0],losers[1])]||0)+1;
  S.partnerLastRound[pKey(winners[0],winners[1])]=S.roundCounter+1;
  S.partnerLastRound[pKey(losers[0],losers[1])]=S.roundCounter+1;
  winners.forEach(function(w){losers.forEach(function(l){var k=pKey(w,l);S.opponentHistory[k]=(S.opponentHistory[k]||0)+1})});
  S.courtUsage[court.id]=(S.courtUsage[court.id]||0)+1;
  // ── Create isolation group for these 4 players ──
  S.roundCounter++;
  S.isolationGroups.push({id:'iso'+S.totalMatches,players:allFour.slice(),createdRound:S.roundCounter,expired:false});
  var rec={id:mid(),matchNum:S.totalMatches+1,date:Date.now(),courtId:court.id,teamA:teamA.slice(),teamB:teamB.slice(),scoreA:sA,scoreB:sB,winner:winner,winnerIds:winners.slice(),loserIds:losers.slice(),duration:duration,isChallenge:court.match.isChallenge};
  S.matchHistory.push(rec);S.currentSession.push(rec.id);S.totalMatches++;
  [...winners,...losers].forEach(function(id){var p=getP(id);if(p){if(!p.matchIds)p.matchIds=[];p.matchIds.push(rec.id)}});
  court.match=null;court.startTime=null;
  if(S.timers[courtIdx]){clearInterval(S.timers[courtIdx]);delete S.timers[courtIdx]}
  // Winners go to bottom first, then losers even lower — as INDIVIDUALS
  winners.forEach(function(id){S.queue.push(id)});
  losers.forEach(function(id){S.queue.push(id)});
  validateQueue();
  toast('Team '+winner+' wins '+wScore+'-'+lScore+' on Court '+court.id+'!');
  // Refill ALL idle courts together (not just this one) so freshly-finished
  // players from this court can mix with players from any other court that
  // is also currently idle, maximizing partner variety instead of being
  // forced to repeat teammates within a single court's tiny refill pool.
  setTimeout(function(){fillAllIdleCourts();renderAll()},300);
  renderAll();
}

// Fills every idle, non-held court in one pass using the full available queue,
// so the matchmaking engine always has the widest possible player pool to
// search for unique-partner combinations instead of being constrained to
// whichever single court just happened to finish first.
//
// Smart hold: if filling an idle court would force a repeat teammate AND
// there are still players actively playing on other courts (meaning more
// players could free up soon and create a bigger, better mixing pool),
// hold that court open briefly instead of forcing the repeat immediately.
function fillAllIdleCourts(){
  var idleIdxs=[];
  S.courts.forEach(function(c,i){if(!c.match&&!c.heldOpen)idleIdxs.push(i)});
  if(!idleIdxs.length)return;

  var stillPlayingElsewhere = S.courts.some(function(c){return c.match});

  idleIdxs.forEach(function(idx){
    var avail=availableQueue();
    if(avail.length<4)return;
    var sorted=avail.slice().sort(function(a,b){return getWaitMinutes(b)-getWaitMinutes(a)});
    var poolSize=S.strictNoRepeatTeammates?Math.min(sorted.length,14):Math.min(sorted.length,8);
    var quickCheck=searchForMatch(sorted.slice(0,poolSize));
    var wouldHaveToRepeat = S.strictNoRepeatTeammates && !quickCheck.bestMatch;

    if(wouldHaveToRepeat && stillPlayingElsewhere && avail.length<8){
      // Hold this court briefly — give other courts a chance to finish too,
      // which widens the pool and may unlock a unique-partner match.
      if(!S.courts[idx].pendingHoldRetries) S.courts[idx].pendingHoldRetries=0;
      if(S.courts[idx].pendingHoldRetries<3){
        S.courts[idx].pendingHoldRetries++;
        setTimeout(function(){fillAllIdleCourts();renderAll()},1500);
        return; // skip assigning this court for now
      }
      // Already retried a few times — accept the situation and proceed
    }
    S.courts[idx].pendingHoldRetries=0;
    assignCourt(idx);
  });
}


// ── COURT FILL ASSISTANT ─────────────────────────────────────────────────────
var pendingFillCourtIdx=null;

// Players still actively part of the club session — excludes anyone marked
// archived (removed from the roster because they finished playing for the
// day). Use this for the roster list, leaderboard, player grid, and any
// matchmaking candidate pool. Match history, PDF exports, and session
// archives must NOT use this — they read S.players directly so archived
// players' games and scores still show up correctly forever.
function nonArchivedPlayers(){
  return S.players.filter(function(p){return !p.isArchived});
}

function getActivePlayerPool(){
  // "Active" = regular players not in flex/sub pool and not archived, for the uneven-count calc
  return nonArchivedPlayers().filter(function(p){return !p.isFlex&&!p.isSub});
}

function renderFillAssistant(){
  var card=document.getElementById('fill-assistant-card');
  if(!card)return;
  var totalActive=getActivePlayerPool().length;
  var activeCourts=S.courts.filter(function(c){return c.match}).length;
  var assigned=S.courts.reduce(function(acc,c){return c.match?acc+4:acc},0);
  var remaining=totalActive % 4;
  var queueRemainder=availableQueue().length % 4;

  // Show panel only when there's an uneven count sitting unassigned in queue
  var showPanel = queueRemainder>0 && availableQueue().length>0 && availableQueue().length<4*Math.ceil(availableQueue().length/4);
  // Simpler: show whenever leftover players exist that can't form a full court
  var leftover = availableQueue().length % 4;
  showPanel = leftover>0;

  if(!showPanel){card.style.display='none';return}
  card.style.display='';

  document.getElementById('fa-total').textContent=totalActive;
  document.getElementById('fa-active-courts').textContent=activeCourts;
  document.getElementById('fa-assigned').textContent=assigned;
  document.getElementById('fa-remaining').textContent=leftover;

  renderFillSuggestion(leftover);
}

function renderFillSuggestion(leftoverCount){
  var box=document.getElementById('fill-suggestion-box');
  var avail=availableQueue();
  var floatingPlayers=avail.slice(-leftoverCount);

  if(!floatingPlayers.length){box.innerHTML='';return}

  // Check flex pool first for a fill candidate
  var flexCandidate=S.flexPool.find(function(id){
    var pl=playingIds();return pl.indexOf(id)===-1 && avail.indexOf(id)===-1;
  });

  var names=floatingPlayers.map(function(id){var p=getP(id);return p?p.name:'?'}).join(', ');

  var html = '<div class="fill-suggest-box">'
    +'<div class="fill-suggest-lbl">Floating Queue &mdash; Waiting for '+(4-leftoverCount)+' More Player'+(4-leftoverCount===1?'':'s')+'</div>'
    +'<div class="fill-suggest-name">'+names+'</div>'
    +'<div class="fill-suggest-reason">These players cannot form a complete court yet ('+leftoverCount+'/4).</div>';

  if(flexCandidate){
    var fp=getP(flexCandidate);
    html += '<div style="border-top:1px solid var(--border);margin:10px 0;padding-top:10px">'
      +'<div class="fill-suggest-lbl">Suggested Fill</div>'
      +'<div class="fill-suggest-name">'+fp.name+' <span class="flex-badge">Flex</span></div>'
      +'<div class="fill-suggest-reason">Available in Flex Pool — ready to fill the gap</div>'
      +'<div class="fill-suggest-actions">'
      +'<button class="fill-pick-btn" id="fa-accept-flex" data-fid="'+flexCandidate+'">&#10003; ACCEPT</button>'
      +'<button class="fill-pick-btn" id="fa-choose-diff" style="border-color:var(--gray);color:var(--gray)">Choose Different Player</button>'
      +'</div></div>';
  } else {
    // Smart fill suggestion from substitute pool / longest wait
    var suggestion=getSmartFillSuggestion(floatingPlayers);
    if(suggestion){
      var sp=getP(suggestion.id);
      html += '<div style="border-top:1px solid var(--border);margin:10px 0;padding-top:10px">'
        +'<div class="fill-suggest-lbl">Suggested Fill</div>'
        +'<div class="fill-suggest-name">'+sp.name+(sp.isSub?' <span class="sub-badge">Sub</span>':'')+'</div>'
        +'<div class="fill-suggest-reason">'+suggestion.reason+'</div>'
        +'<div class="fill-suggest-actions">'
        +'<button class="fill-pick-btn" id="fa-accept-flex" data-fid="'+suggestion.id+'">&#10003; ACCEPT</button>'
        +'<button class="fill-pick-btn" id="fa-choose-diff" style="border-color:var(--gray);color:var(--gray)">Choose Different Player</button>'
        +'</div></div>';
    } else {
      html += '<div style="font-size:12px;color:var(--gray);margin-top:8px">No additional players available to fill the gap yet. Waiting for next check-in.</div>';
    }
  }
  html += '</div>';
  box.innerHTML=html;

  var acceptBtn=document.getElementById('fa-accept-flex');
  if(acceptBtn)acceptBtn.addEventListener('click',function(){
    acceptFillSuggestion(this.getAttribute('data-fid'), floatingPlayers);
  });
  var diffBtn=document.getElementById('fa-choose-diff');
  if(diffBtn)diffBtn.addEventListener('click',function(){
    openFillModalForFloating(floatingPlayers);
  });
}

// Smart Fill Algorithm — priority order from spec:
// 1. Longest waiting player  2. Fewest games played
// 3. Lowest court participation  4/5. No recent partner/opponent conflicts
function getSmartFillSuggestion(excludeIds){
  var pl=playingIds();
  var candidates=nonArchivedPlayers().filter(function(p){
    return pl.indexOf(p.id)===-1
      && excludeIds.indexOf(p.id)===-1
      && S.queue.indexOf(p.id)===-1; // not already actively queued elsewhere
  });
  // Include sub pool explicitly even if technically "waiting" already
  if(!candidates.length)return null;

  candidates.sort(function(a,b){
    var waitA=getWaitMinutes(a.id),waitB=getWaitMinutes(b.id);
    if(waitB!==waitA)return waitB-waitA; // longest wait first
    if(a.played!==b.played)return a.played-b.played; // fewest games
    return 0;
  });

  var pick=candidates[0];
  var waitM=getWaitMinutes(pick.id);
  var reason = waitM>0
    ? 'Longest Wait Time ('+waitM+' minute'+(waitM===1?'':'s')+')'
    : 'Fewest Games Played ('+pick.played+')';
  return {id:pick.id, reason:reason};
}

function acceptFillSuggestion(fillId, floatingPlayers){
  // Remove from flex pool if applicable
  var fi=S.flexPool.indexOf(fillId);if(fi>-1)S.flexPool.splice(fi,1);
  // Add to the main queue right alongside the floating players so a full 4 forms
  if(S.queue.indexOf(fillId)===-1)S.queue.push(fillId);
  var p=getP(fillId);if(p)p.waitSince=p.waitSince||Date.now();
  toast((p?p.name:'Player')+' added to fill the court!');
  renderAll();
  // Try to assign immediately if a court is open
  var idleIdx=S.courts.findIndex(function(c){return !c.match&&!c.heldOpen});
  if(idleIdx>-1)setTimeout(function(){assignCourt(idleIdx);renderAll()},150);
}

function openFillModalForFloating(floatingPlayers){
  pendingFillCourtIdx='floating';
  document.getElementById('fill-modal-sub').textContent='Select any waiting, resting, or volunteer player to complete the group of 4.';
  renderFillPlayerList(floatingPlayers);
  document.getElementById('fill-modal-overlay').classList.remove('hidden');
}

function openFillModalForCourt(courtIdx){
  pendingFillCourtIdx=courtIdx;
  document.getElementById('fill-modal-sub').textContent='Select a player to fill the empty slot on this court.';
  renderFillPlayerList([]);
  document.getElementById('fill-modal-overlay').classList.remove('hidden');
}

function renderFillPlayerList(excludeIds){
  var pl=playingIds();
  var avail=nonArchivedPlayers().filter(function(p){return pl.indexOf(p.id)===-1 && excludeIds.indexOf(p.id)===-1});
  // Sort: flex/sub first, then by wait time
  avail.sort(function(a,b){
    if((a.isFlex||a.isSub)!==(b.isFlex||b.isSub))return (b.isFlex||b.isSub)?1:-1;
    return getWaitMinutes(b.id)-getWaitMinutes(a.id);
  });
  var el=document.getElementById('fill-player-list');
  el.innerHTML=avail.map(function(p){
    var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
    var waitM=getWaitMinutes(p.id);
    return '<button class="player-select-btn" data-fpid="'+p.id+'" style="justify-content:flex-start">'
      +'<div class="q-avatar" style="width:26px;height:26px;font-size:10px">'+ini+'</div>'
      +'<span style="flex:1">'+p.name+(p.isFlex?'<span class="flex-badge">Flex</span>':'')+(p.isSub?'<span class="sub-badge">Sub</span>':'')+'</span>'
      +'<span style="font-size:10px;color:var(--gray)">'+waitM+'m wait</span>'
      +'</button>';
  }).join('')||'<div class="empty">No available players</div>';
  el.querySelectorAll('[data-fpid]').forEach(function(btn){
    btn.addEventListener('click',function(){
      var pid=this.getAttribute('data-fpid');
      document.getElementById('fill-modal-overlay').classList.add('hidden');
      if(pendingFillCourtIdx==='floating'){
        acceptFillSuggestion(pid,[]);
      } else if(typeof pendingFillCourtIdx==='number'){
        fillCourtSlot(pendingFillCourtIdx,pid);
      }
    });
  });
}

function fillCourtSlot(courtIdx,pid){
  var court=S.courts[courtIdx];if(!court)return;
  var fi=S.flexPool.indexOf(pid);if(fi>-1)S.flexPool.splice(fi,1);
  var qi=S.queue.indexOf(pid);if(qi>-1)S.queue.splice(qi,1);
  var p=getP(pid);if(p)p.status='playing';
  if(!court.match){
    // No match yet — try to form one immediately including this player
    var avail=availableQueue().filter(function(id){return id!==pid});
    if(avail.length>=3){
      var three=avail.slice(0,3);
      var four=[pid].concat(three);
      court.match={teamA:[four[0],four[1]],teamB:[four[2],four[3]],isChallenge:false};
      court.startTime=Date.now();
      S.liveScores[court.id]={a:0,b:0};
      four.forEach(function(id){var i=S.queue.indexOf(id);if(i>-1)S.queue.splice(i,1);var pp=getP(id);if(pp)pp.status='playing'});
      startTimer(courtIdx);
      toast('Court '+court.id+' filled and match started!');
    } else {
      toast('Not enough players yet — added to queue for Court '+court.id);
      if(S.queue.indexOf(pid)===-1)S.queue.push(pid);
    }
  }
  renderAll();
}

document.getElementById('fill-modal-cancel').addEventListener('click',function(){
  document.getElementById('fill-modal-overlay').classList.add('hidden');
});

// ── END GAME MODAL ─────────────────────────────────────────────────────────────
var pendingEndGame={courtIdx:null};
var egManualSelected=[];
function openEndGameModal(courtIdx){
  var court=S.courts[courtIdx];if(!court||!court.match)return;
  pendingEndGame.courtIdx=courtIdx;
  egManualSelected=[];
  var pA1=getP(court.match.teamA[0]),pA2=getP(court.match.teamA[1]);
  var pB1=getP(court.match.teamB[0]),pB2=getP(court.match.teamB[1]);
  document.getElementById('eg-title').textContent='End Game — Court '+court.id;
  document.getElementById('eg-ta1').textContent=pA1?pA1.name:'?';
  document.getElementById('eg-ta2').textContent=pA2?pA2.name:'?';
  document.getElementById('eg-tb1').textContent=pB1?pB1.name:'?';
  document.getElementById('eg-tb2').textContent=pB2?pB2.name:'?';
  // Preview who plays next
  var currentIds=court.match.teamA.concat(court.match.teamB);
  var simQ=S.queue.slice().concat(currentIds);
  var simPl=playingIds().filter(function(id){return currentIds.indexOf(id)===-1});
  var simAvail=simQ.filter(function(id){return simPl.indexOf(id)===-1});
  var nextEl=document.getElementById('eg-next-preview');
  if(simAvail.length>=4){
    var four=simAvail.slice(0,4);
    var _ta=four.slice(0,2).map(function(id){var p=getP(id);return p?p.name:'?'}).join(' & ');
    var _tb=four.slice(2,4).map(function(id){var p=getP(id);return p?p.name:'?'}).join(' & ');
    nextEl.innerHTML=_ta+' <span style="color:var(--gray2)">VS</span> '+_tb;
  }else{nextEl.textContent='Not enough players in queue';}
  document.getElementById('eg-no-refill').checked=false;
  document.getElementById('eg-manual-pick').checked=false;
  document.getElementById('eg-manual-picker-box').style.display='none';
  document.getElementById('endgame-modal').classList.remove('hidden');
}

function renderEgManualPlayerList(courtIdx){
  var court=S.courts[courtIdx];if(!court)return;
  var currentIds=court.match?court.match.teamA.concat(court.match.teamB):[];
  // Eligible pool: anyone not currently playing on a DIFFERENT court.
  // The 4 players finishing THIS game are included since they may want
  // to keep playing on this same court if the admin chooses them again.
  var pl=playingIds().filter(function(id){return currentIds.indexOf(id)===-1});
  var pool=nonArchivedPlayers().filter(function(p){return pl.indexOf(p.id)===-1});
  var el=document.getElementById('eg-manual-player-list');
  el.innerHTML=pool.map(function(p){
    var sel=egManualSelected.indexOf(p.id)>-1;
    var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
    return '<button class="player-select-btn'+(sel?' selected':'')+'" data-pid="'+p.id+'">'
      +'<div class="q-avatar" style="width:26px;height:26px;font-size:10px;'+(sel?'border-color:var(--gold);color:var(--gold)':'')+'">'+ini+'</div>'
      +'<span style="flex:1">'+p.name+'</span>'
      +'<span class="sel-check">'+(sel?'&#10003;':'')+'</span>'
      +'</button>';
  }).join('')||'<div class="empty">No eligible players</div>';
  document.getElementById('eg-manual-sel-count').textContent='SELECT 4 PLAYERS — '+egManualSelected.length+' / 4';
  el.querySelectorAll('.player-select-btn').forEach(function(btn){
    btn.addEventListener('click',function(){
      var pid=this.getAttribute('data-pid');
      var idx=egManualSelected.indexOf(pid);
      if(idx>-1)egManualSelected.splice(idx,1);
      else if(egManualSelected.length<4)egManualSelected.push(pid);
      else{toast('Max 4 players — deselect one first');return}
      renderEgManualPlayerList(courtIdx);
    });
  });
}

function confirmEndGame(){
  var courtIdx=pendingEndGame.courtIdx;
  var court=S.courts[courtIdx];if(!court||!court.match)return;
  var noRefill=document.getElementById('eg-no-refill').checked;
  var manualPick=document.getElementById('eg-manual-pick').checked;
  if(manualPick && egManualSelected.length!==4){
    toast('Select exactly 4 players first, or uncheck manual selection');
    return;
  }
  document.getElementById('endgame-modal').classList.add('hidden');
  var ids=court.match.teamA.concat(court.match.teamB);
  ids.forEach(function(id){var p=getP(id);if(p){p.status='waiting';p.lastResult='';}S.queue.push(id)});
  court.match=null;court.startTime=null;
  if(S.timers[courtIdx]){clearInterval(S.timers[courtIdx]);delete S.timers[courtIdx]}
  validateQueue();

  if(manualPick){
    // Admin hand-picked exactly who plays next on this specific court —
    // pull those 4 out of the queue and start the match directly,
    // bypassing the automatic matchmaking engine entirely for this match.
    court.heldOpen=false;
    var chosen=egManualSelected.slice();
    chosen.forEach(function(id){var i=S.queue.indexOf(id);if(i>-1)S.queue.splice(i,1)});
    court.match={teamA:[chosen[0],chosen[1]],teamB:[chosen[2],chosen[3]],isChallenge:false};
    court.startTime=Date.now();
    S.liveScores[court.id]={a:0,b:0};
    chosen.forEach(function(id){var p=getP(id);if(p)p.status='playing'});
    startTimer(courtIdx);
    toast('Court '+court.id+' started with manually selected players!');
    renderAll();
  } else if(noRefill){
    court.heldOpen=true;
    toast('Game ended on Court '+court.id+' — left idle.');
    renderAll();
  }else{
    court.heldOpen=false;
    setTimeout(function(){assignCourt(courtIdx);renderAll()},200);
    toast('Game ended on Court '+court.id+' — next players assigned!');
    renderAll();
  }
}

// ── REPLACE PLAYER ──────────────────────────────────────────────────────────────
var replaceState={courtIdx:null,leavingId:null};
function openReplaceModal(courtIdx){
  var court=S.courts[courtIdx];if(!court||!court.match)return;
  replaceState={courtIdx:courtIdx,leavingId:null};
  document.getElementById('replace-modal-title').textContent='Replace Player — Court '+court.id;
  document.getElementById('replace-incoming-wrap').style.display='none';
  // Show current players to select who's leaving
  var allIds=court.match.teamA.concat(court.match.teamB);
  var ll=document.getElementById('replace-leaving-list');
  ll.innerHTML=allIds.map(function(id){
    var p=getP(id);if(!p)return'';
    var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
    return '<button class="replace-player-btn" data-lid="'+id+'">'
      +'<div class="q-avatar" style="width:26px;height:26px;font-size:10px">'+ini+'</div>'
      +'<span>'+p.name+'</span>'+skillTag(p.skill)
      +'</button>';
  }).join('');
  ll.querySelectorAll('.replace-player-btn').forEach(function(btn){
    btn.addEventListener('click',function(){
      replaceState.leavingId=this.getAttribute('data-lid');
      ll.querySelectorAll('.replace-player-btn').forEach(function(b){b.style.borderColor='';b.style.background=''});
      this.style.borderColor='var(--red)';this.style.background='var(--red-dim)';
      showReplaceIncoming();
    });
  });
  document.getElementById('replace-modal').classList.remove('hidden');
}
function showReplaceIncoming(){
  var wrap=document.getElementById('replace-incoming-wrap');wrap.style.display='';
  var il=document.getElementById('replace-incoming-list');
  var avail=availableQueue().filter(function(id){return id!==replaceState.leavingId});
  il.innerHTML=avail.map(function(id){
    var p=getP(id);if(!p)return'';
    var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
    return '<button class="replace-player-btn" data-rid="'+id+'">'
      +'<div class="q-avatar" style="width:26px;height:26px;font-size:10px">'+ini+'</div>'
      +'<span>'+p.name+'</span>'+skillTag(p.skill)
      +'<span class="q-games" style="margin-left:auto;font-size:11px;color:var(--gray)">'+p.played+'G</span>'
      +'</button>';
  }).join('')||'<div class="empty">No players in queue</div>';
  il.querySelectorAll('.replace-player-btn').forEach(function(btn){
    btn.addEventListener('click',function(){executeReplace(this.getAttribute('data-rid'))});
  });
}
function executeReplace(incomingId){
  var courtIdx=replaceState.courtIdx;
  var leavingId=replaceState.leavingId;
  var court=S.courts[courtIdx];if(!court||!court.match)return;
  document.getElementById('replace-modal').classList.add('hidden');
  // Swap in court match
  ['teamA','teamB'].forEach(function(team){
    var idx=court.match[team].indexOf(leavingId);
    if(idx>-1)court.match[team][idx]=incomingId;
  });
  // Remove incoming from queue, add leaving to queue
  var qi=S.queue.indexOf(incomingId);if(qi>-1)S.queue.splice(qi,1);
  var lp=getP(leavingId);if(lp){lp.status='waiting';lp.lastResult='';}S.queue.push(leavingId);
  var ip=getP(incomingId);if(ip){ip.status='playing';}
  // Note substitution in match record (if needed later)
  if(!court.match.subs)court.match.subs=[];
  court.match.subs.push({out:leavingId,in:incomingId,time:Date.now()});
  validateQueue();
  var lName=lp?lp.name:'?',iName=ip?ip.name:'?';
  toast(iName+' replaces '+lName+' on Court '+court.id+'!');
  renderAll();
}

function removeLeavingPlayerEntirely(){
  var courtIdx=replaceState.courtIdx;
  var leavingId=replaceState.leavingId;
  if(!leavingId)return;
  var p=getP(leavingId);var name=p?p.name:'Player';
  if(!confirm(name+' will be completely removed from this session — including the live match they are currently playing. Continue?'))return;
  document.getElementById('replace-modal').classList.add('hidden');
  // Use the existing full removePlayer flow — it already handles freeing the
  // court (with their 3 teammates returning to the front of the queue) and
  // cleaning up the queue/flex pool/timers safely.
  removePlayer(leavingId);
}

// ── CHALLENGE COURT ────────────────────────────────────────────────────────────
// The Challenge List is a completely separate roster built by the admin
// inside this modal. It does NOT touch S.queue or the regular matchmaking
// rotation. Random 4 and manual selection both pull ONLY from this list.

function openChallengeModal(){
  challengeState={courtId:null,selected:[]};
  document.getElementById('challenge-modal-overlay').classList.remove('hidden');
  document.getElementById('challenge-list-add-input').value='';
  hideChallengeSuggestions();
  renderChallengeListMembers();
  renderChallengePicker();
  renderChallengePlayerList();
  updateChallengePreview();
}

// Type-ahead search — matches existing players by name as the admin types.
// If no exact match exists, an "Add as guest" option lets the admin type a
// brand new name that isn't anywhere in the main roster/queue at all —
// they exist ONLY for Challenge Court purposes.
var challengeHighlightIdx=-1;
function searchChallengeCandidates(query){
  var q=query.trim().toLowerCase();
  var pool=nonArchivedPlayers().concat(Object.values(S.guestPlayers));
  var notOnList=pool.filter(function(p){return S.challengeList.indexOf(p.id)===-1});
  if(!q)return notOnList.slice(0,8);
  return notOnList.filter(function(p){return p.name.toLowerCase().indexOf(q)>-1}).slice(0,8);
}

function hasExactNameMatch(query){
  var q=query.trim().toLowerCase();
  if(!q)return true;
  var pool=nonArchivedPlayers().concat(Object.values(S.guestPlayers));
  return pool.some(function(p){return p.name.toLowerCase()===q});
}

function renderChallengeSuggestions(){
  var input=document.getElementById('challenge-list-add-input');
  var box=document.getElementById('challenge-list-suggestions');
  var query=input.value;
  var matches=searchChallengeCandidates(query);
  challengeHighlightIdx=-1;
  var html='';
  html+=matches.map(function(p){
    var isGuest=!S.players.some(function(pp){return pp.id===p.id});
    return '<div class="challenge-suggest-item" data-pid="'+p.id+'"><span>'+p.name+(isGuest?' <span class="guest-badge">Guest</span>':'')+'</span>'+(isGuest?'':skillTag(p.skill))+'</div>';
  }).join('');
  // Offer "add as new guest" whenever the typed text isn't an exact existing name
  var trimmed=query.trim();
  if(trimmed && !hasExactNameMatch(trimmed)){
    html+='<div class="challenge-suggest-item challenge-suggest-newguest" data-newguest="'+trimmed.replace(/"/g,'&quot;')+'"><span>&#10010; Add "'+trimmed+'" as a new guest player</span></div>';
  }
  if(!html){
    box.innerHTML='<div class="challenge-suggest-empty">No more players to add</div>';
    box.classList.add('show');
    return;
  }
  box.innerHTML=html;
  box.classList.add('show');
  box.querySelectorAll('.challenge-suggest-item[data-pid]').forEach(function(item){
    item.addEventListener('mousedown',function(e){
      e.preventDefault();
      selectChallengeSuggestion(this.getAttribute('data-pid'));
    });
  });
  var newGuestEl=box.querySelector('.challenge-suggest-newguest');
  if(newGuestEl){
    newGuestEl.addEventListener('mousedown',function(e){
      e.preventDefault();
      createGuestAndAdd(this.getAttribute('data-newguest'));
    });
  }
}

function hideChallengeSuggestions(){
  var box=document.getElementById('challenge-list-suggestions');
  box.classList.remove('show');
  box.innerHTML='';
  challengeHighlightIdx=-1;
}

function selectChallengeSuggestion(pid){
  if(!pid)return;
  if(S.challengeList.indexOf(pid)>-1){toast('Already on the Challenge List');return}
  S.challengeList.push(pid);
  var input=document.getElementById('challenge-list-add-input');
  input.value='';
  hideChallengeSuggestions();
  renderChallengeListMembers();
  renderChallengePlayerList();
  var p=getP(pid);
  toast((p?p.name:'Player')+' added to Challenge List');
  input.focus();
}

// Create a brand new guest player that does NOT touch the main roster or
// the regular queue — exists only so they can appear on a Challenge Court.
function createGuestAndAdd(name){
  name=(name||'').trim();
  if(!name){toast('Type a name first');return}
  var gid='guest_'+Date.now()+Math.random().toString(36).slice(2,6);
  S.guestPlayers[gid]={id:gid,name:name,skill:'intermediate',wins:0,losses:0,played:0,streak:0,bestStreak:0,status:'waiting',lastResult:'',totalPts:0,matchIds:[],waitSince:Date.now(),isGuest:true};
  S.challengeList.push(gid);
  var input=document.getElementById('challenge-list-add-input');
  input.value='';
  hideChallengeSuggestions();
  renderChallengeListMembers();
  renderChallengePlayerList();
  toast(name+' added as a guest player!');
  input.focus();
}

function addToChallengeList(){
  // Triggered by the "+ Add" button.
  // If the typed text exactly matches an existing player or guest, add them.
  // Otherwise, create a brand new guest player with that name.
  var input=document.getElementById('challenge-list-add-input');
  var typed=input.value.trim();
  if(!typed){toast('Type a name first');return}
  var matches=searchChallengeCandidates(typed);
  var exact=matches.find(function(p){return p.name.toLowerCase()===typed.toLowerCase()});
  if(exact){
    selectChallengeSuggestion(exact.id);
  } else if(matches.length){
    // No exact match but partial matches exist — add the closest one
    selectChallengeSuggestion(matches[0].id);
  } else {
    createGuestAndAdd(typed);
  }
}

function removeFromChallengeList(pid){
  var i=S.challengeList.indexOf(pid);if(i>-1)S.challengeList.splice(i,1);
  var si=challengeState.selected.indexOf(pid);if(si>-1)challengeState.selected.splice(si,1);
  // Guest players are disposable — delete their record entirely once removed
  if(S.guestPlayers[pid])delete S.guestPlayers[pid];
  renderChallengeListMembers();
  renderChallengePlayerList();
  updateChallengePreview();
}

function renderChallengeListMembers(){
  var el=document.getElementById('challenge-list-members');
  document.getElementById('challenge-list-count').textContent=S.challengeList.length;
  if(!S.challengeList.length){
    el.innerHTML='<div class="challenge-list-empty">No players on the Challenge List yet. Add players above.</div>';
    return;
  }
  el.innerHTML=S.challengeList.map(function(pid){
    var p=getP(pid);if(!p)return'';
    var isGuest=!!p.isGuest;
    return '<div class="challenge-list-member">'
      +'<span class="challenge-list-member-name">'+p.name+(isGuest?' <span class="guest-badge">Guest</span>':'')+'</span>'
      +(isGuest?'':skillTag(p.skill))
      +'<button class="challenge-list-remove" data-rid="'+pid+'" title="Remove from list">&times;</button>'
      +'</div>';
  }).join('');
  el.querySelectorAll('.challenge-list-remove').forEach(function(btn){
    btn.addEventListener('click',function(){removeFromChallengeList(this.getAttribute('data-rid'))});
  });
}

function pickRandom4(){
  if(S.challengeList.length<4){toast('Add at least 4 players to the Challenge List first');return}
  var pl=playingIds();
  var avail=S.challengeList.filter(function(id){return pl.indexOf(id)===-1});
  if(avail.length<4){toast('Need at least 4 available players on the Challenge List');return}
  // Shuffle and pick 4
  for(var i=avail.length-1;i>0;i--){var j=Math.floor(Math.random()*(i+1));var t=avail[i];avail[i]=avail[j];avail[j]=t}
  challengeState.selected=avail.slice(0,4);
  renderChallengePlayerList();updateChallengePreview();
  toast('4 random players selected from Challenge List!');
}

function renderChallengePicker(){
  var el=document.getElementById('challenge-court-picker');
  el.innerHTML=S.courts.map(function(c){
    var active=challengeState.courtId===c.id?' active':'';
    return '<button class="court-opt'+active+'" data-cid="'+c.id+'">C'+c.id+(c.match?' *':'')+'</button>';
  }).join('');
  el.querySelectorAll('.court-opt').forEach(function(btn){btn.addEventListener('click',function(){challengeState.courtId=parseInt(this.getAttribute('data-cid'));renderChallengePicker()})});
}

function renderChallengePlayerList(){
  var el=document.getElementById('challenge-player-list');
  var pl=playingIds();
  // Pull ONLY from the Challenge List, not the full roster/queue
  var avail=S.challengeList.map(function(id){return getP(id)}).filter(function(p){return p&&pl.indexOf(p.id)===-1});
  el.innerHTML=avail.map(function(p){
    var sel=challengeState.selected.indexOf(p.id)>-1;
    var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
    return '<button class="player-select-btn'+(sel?' selected':'')+'" data-pid="'+p.id+'">'
      +'<div class="q-avatar" style="width:26px;height:26px;font-size:10px;'+(sel?'border-color:var(--red);color:var(--red2)':'')+'">'+ ini+'</div>'
      +'<span style="flex:1">'+p.name+(p.isGuest?' <span class="guest-badge">Guest</span>':'')+'</span>'
      +'<span class="sel-check">'+(sel?'&#10003;':'')+'</span>'
      +'</button>';
  }).join('')||'<div class="empty">Challenge List is empty &mdash; add players above</div>';
  document.getElementById('challenge-sel-count').textContent=challengeState.selected.length+' / 4 selected';
  el.querySelectorAll('.player-select-btn').forEach(function(btn){
    btn.addEventListener('click',function(){
      var pid=this.getAttribute('data-pid');
      var idx=challengeState.selected.indexOf(pid);
      if(idx>-1)challengeState.selected.splice(idx,1);
      else if(challengeState.selected.length<4)challengeState.selected.push(pid);
      else{toast('Max 4 players — deselect one first');return}
      renderChallengePlayerList();updateChallengePreview();
    });
  });
}
function updateChallengePreview(){
  var s=challengeState.selected;
  [['ch-a1','Player 1'],['ch-a2','Player 2'],['ch-b1','Player 3'],['ch-b2','Player 4']].forEach(function(pair,i){
    var el=document.getElementById(pair[0]);var p=s[i]?getP(s[i]):null;
    el.textContent=p?p.name:pair[1];el.className='challenge-slot'+(p?' filled':'');
  });
}
function startChallengeMatch(){
  if(!challengeState.courtId){toast('Select a court first!');return}
  if(challengeState.selected.length!==4){toast('Select exactly 4 players!');return}
  var courtIdx=S.courts.findIndex(function(c){return c.id===challengeState.courtId});
  var court=S.courts[courtIdx];
  if(court.match){
    var prev=court.match.teamA.concat(court.match.teamB);
    prev.forEach(function(id){var p=getP(id);if(p){p.status='waiting';}S.queue.push(id)});
    court.match=null;court.startTime=null;
    if(S.timers[courtIdx]){clearInterval(S.timers[courtIdx]);delete S.timers[courtIdx]}
  }
  // Remove the 4 selected challenge players from the regular queue ONLY if
  // they happen to be sitting in it (e.g. they were already in rotation).
  // This never touches anyone else's queue position.
  challengeState.selected.forEach(function(id){var i=S.queue.indexOf(id);if(i>-1)S.queue.splice(i,1)});
  var teamA=[challengeState.selected[0],challengeState.selected[1]];
  var teamB=[challengeState.selected[2],challengeState.selected[3]];
  court.match={teamA:teamA,teamB:teamB,isChallenge:true};court.startTime=Date.now();
  court.heldOpen=false;
  S.liveScores[court.id]={a:0,b:0};
  challengeState.selected.forEach(function(id){var p=getP(id);if(p)p.status='playing'});
  startTimer(courtIdx);
  document.getElementById('challenge-modal-overlay').classList.add('hidden');
  toast('Challenge match started on Court '+court.id+'!');renderAll();
}

// ── TIMERS ─────────────────────────────────────────────────────────────────────
function startTimer(idx){
  if(S.timers[idx])clearInterval(S.timers[idx]);
  S.timers[idx]=setInterval(function(){
    var el=document.getElementById('tmr-'+idx);
    if(S.courts[idx]&&S.courts[idx].match){var s=Math.floor((Date.now()-S.courts[idx].startTime)/1000);var ts=pad(Math.floor(s/60))+':'+pad(s%60);if(el)el.textContent=ts;var el2=document.getElementById('tmr2-'+idx);if(el2)el2.textContent=ts;}
  },1000);
}

// ── COURTS ─────────────────────────────────────────────────────────────────────
function setCourts(n){
  var oldCourts = S.courts;
  if(n > oldCourts.length){
    // ADDING courts: keep every existing court (and its live match) exactly
    // as-is, just append new empty courts at the end. Nobody currently
    // playing is touched.
    var added = [];
    for(var i=oldCourts.length; i<n; i++){
      added.push({id:i+1, match:null, startTime:null, heldOpen:false});
    }
    S.courts = oldCourts.concat(added);
  } else if(n < oldCourts.length){
    // REMOVING courts: only the courts being cut need their players
    // returned to the queue. Courts that remain (1 through n) are left
    // completely untouched — their live matches keep running.
    var removed = oldCourts.slice(n);
    var removedIds = removed.reduce(function(acc,c){return c.match?acc.concat(c.match.teamA,c.match.teamB):acc},[]);
    removedIds.forEach(function(id){
      var p=getP(id); if(p)p.status='waiting';
      var qi=S.queue.indexOf(id); if(qi===-1)S.queue.unshift(id);
    });
    removed.forEach(function(c,idx){
      var realIdx = n+idx;
      if(S.timers[realIdx]){clearInterval(S.timers[realIdx]);delete S.timers[realIdx]}
    });
    S.courts = oldCourts.slice(0, n);
  }
  // n === oldCourts.length: nothing to do, courts stay exactly as they are
  S.numCourts=n;renderCourtPicker();renderAll();
}
function renderCourtPicker(){
  var el=document.getElementById('court-picker');if(!el)return;
  el.innerHTML=[1,2,3,4,5,6].map(function(n){return'<button class="court-opt'+(S.numCourts===n?' active':'')+'" data-n="'+n+'">'+n+'</button>'}).join('');
  el.querySelectorAll('.court-opt').forEach(function(btn){btn.addEventListener('click',function(){setCourts(parseInt(this.getAttribute('data-n')))})});
}

// ── RENDER ─────────────────────────────────────────────────────────────────────
function renderAll(){renderCourts();renderQueue();renderHistory();renderPlayers();renderLeaderboard();renderAnalytics();renderSession();renderAdmin();renderStats();renderTV();renderFillAssistant();saveState()}

function renderStats(){
  var playing=S.courts.filter(function(c){return c.match}).length*4;
  var active=S.courts.filter(function(c){return c.match}).length;
  document.getElementById('hs-playing').textContent=playing;
  document.getElementById('hs-waiting').textContent=S.queue.length;
  document.getElementById('hs-matches').textContent=S.totalMatches;
  document.getElementById('st-players').textContent=nonArchivedPlayers().length;
  document.getElementById('st-matches').textContent=S.totalMatches;
  document.getElementById('st-active').textContent=active;
  document.getElementById('st-queued').textContent=S.queue.length;
}


// ── LIVE SCORE TRACKING ────────────────────────────────────────────────────────
function incScore(courtId, team){
  if(!S.liveScores[courtId]) S.liveScores[courtId]={a:0,b:0};
  S.liveScores[courtId][team]++;
  updateScoreDisplay(courtId);
  saveState();
}
function decScore(courtId, team){
  if(!S.liveScores[courtId]) S.liveScores[courtId]={a:0,b:0};
  if(S.liveScores[courtId][team]>0) S.liveScores[courtId][team]--;
  updateScoreDisplay(courtId);
  saveState();
}
function updateScoreDisplay(courtId){
  var ls=S.liveScores[courtId]||{a:0,b:0};
  var sA=document.getElementById('live-score-a-'+courtId);
  var sB=document.getElementById('live-score-b-'+courtId);
  if(sA) sA.textContent=ls.a;
  if(sB) sB.textContent=ls.b;
  // Update leading/trailing color
  if(sA&&sB){
    sA.className='cv-score-num'+(ls.a>ls.b?' leading':ls.a<ls.b?' trailing':'');
    sB.className='cv-score-num'+(ls.b>ls.a?' leading':ls.b<ls.a?' trailing':'');
  }
}

function buildCourtHTML(match, courtIdx){
  // ACCURATE PICKLEBALL COURT — HORIZONTAL / LANDSCAPE LAYOUT
  // Real dims: 44ft wide x 20ft tall (rotated from portrait)
  // ViewBox: 440 wide x 220 tall — wide format gives much more horizontal
  // room for larger player name cards and text than the old narrow portrait
  // court did.
  //
  // Layout (left to right):
  //   x=0:    Left sideline (was top baseline)
  //   x=150:  Left NVZ line (kitchen) — 7ft from net
  //   x=220:  NET (center)
  //   x=290:  Right NVZ line
  //   x=440:  Right sideline

  var VW=440, VH=220;
  var netX  = 220;
  var nvzL  = 150;
  var nvzR  = 290;
  var midY  = 110;
  var lw    = 2;      // line width
  var surf  = '#ffffff';
  var lineC = courtAccent();
  var netC  = courtDark();

  var s = '<svg viewBox="0 0 '+VW+' '+VH+'" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%;height:100%">';

  // Court surface (white)
  s += '<rect x="0" y="0" width="'+VW+'" height="'+VH+'" fill="'+surf+'"/>';

  // Outer boundary (sidelines + baselines) — accent color, thick
  s += '<rect x="0" y="0" width="'+VW+'" height="'+VH+'" fill="none" stroke="'+lineC+'" stroke-width="3"/>';

  // NVZ / Kitchen lines — full height, vertical (parallel to net)
  s += '<line x1="'+nvzL+'" y1="0" x2="'+nvzL+'" y2="'+VH+'" stroke="'+lineC+'" stroke-width="'+lw+'"/>';
  s += '<line x1="'+nvzR+'" y1="0" x2="'+nvzR+'" y2="'+VH+'" stroke="'+lineC+'" stroke-width="'+lw+'"/>';

  // Center service line — from left baseline to left NVZ line (NOT through NVZ)
  s += '<line x1="0" y1="'+midY+'" x2="'+nvzL+'" y2="'+midY+'" stroke="'+lineC+'" stroke-width="'+lw+'"/>';
  // Center service line — from right NVZ line to right baseline
  s += '<line x1="'+nvzR+'" y1="'+midY+'" x2="'+VW+'" y2="'+midY+'" stroke="'+lineC+'" stroke-width="'+lw+'"/>';

  // NET — thick dark vertical bar at center
  s += '<rect x="'+(netX-3)+'" y="0" width="6" height="'+VH+'" fill="'+netC+'"/>';
  // Net posts (circles at top and bottom ends)
  s += '<circle cx="'+netX+'" cy="0" r="5" fill="'+courtPostFill()+'" stroke="'+courtPostStroke()+'" stroke-width="1"/>';
  s += '<circle cx="'+netX+'" cy="'+VH+'" r="5" fill="'+courtPostFill()+'" stroke="'+courtPostStroke()+'" stroke-width="1"/>';
  // Net label
  s += '<text x="'+netX+'" y="'+(midY+1)+'" fill="#fff" font-size="8" font-family="Rajdhani,sans-serif" font-weight="700" letter-spacing="3" text-anchor="middle" dominant-baseline="middle" transform="rotate(-90,'+netX+','+midY+')">NET</text>';

  // NVZ text labels (vertical orientation, inside the NVZ zones)
  var nvzMidL = nvzL / 2;
  var nvzMidR = nvzR + (VW - nvzR) / 2;
  s += '<text x="'+nvzMidL+'" y="'+midY+'" fill="'+courtAccentSoft()+'" font-size="7" font-family="Rajdhani,sans-serif" font-weight="600" letter-spacing="2" text-anchor="middle" dominant-baseline="middle">NON-VOLLEY ZONE</text>';
  s += '<text x="'+nvzMidR+'" y="'+midY+'" fill="'+courtAccentSoft()+'" font-size="7" font-family="Rajdhani,sans-serif" font-weight="600" letter-spacing="2" text-anchor="middle" dominant-baseline="middle">NON-VOLLEY ZONE</text>';

  // PLAYERS — horizontal layout
  // Team A = LEFT half (left of net), Team B = RIGHT half (right of net)
  // Each team: P1/P3 top service area, P2/P4 bottom service area
  // Left service area mid: x = nvzL / 2 = 75
  // Right service area mid: x = nvzR + (VW-nvzR)/2 = 365
  //
  // Vertical fit: each half is 110 units tall (0-110 top, 110-220 bottom).
  // Circle (r=17) + gap (6) + card (38 tall) = 78 units total, centered
  // within each half — still comfortably clears the center service line and
  // the court's outer edge while giving the name text noticeably more room
  // than the previous smaller sizing.

  if(match){
    var r = 17;
    var cardH = 38;
    var gap = 6;
    var topHalfCenterY = midY / 2;            // 55
    var botHalfCenterY = midY + (VH-midY)/2;   // 165
    var contentH = (r*2) + gap + cardH;        // total vertical footprint
    var topCy = topHalfCenterY - contentH/2 + r;   // circle center, top half
    var botCy = botHalfCenterY - contentH/2 + r;   // circle center, bottom half

    var positions = [
      {pid:match.teamA[0], label:'P1', team:'A', cx:Math.round(nvzL*0.5), cy:topCy},
      {pid:match.teamA[1], label:'P2', team:'A', cx:Math.round(nvzL*0.5), cy:botCy},
      {pid:match.teamB[0], label:'P3', team:'B', cx:Math.round(nvzR+(VW-nvzR)*0.5), cy:topCy},
      {pid:match.teamB[1], label:'P4', team:'B', cx:Math.round(nvzR+(VW-nvzR)*0.5), cy:botCy}
    ];
    positions.forEach(function(pos){
      var p = getP(pos.pid);
      var name = p ? p.name : '?';
      var firstName = name.split(' ')[0];
      // Card width scales with name length but stays within the service-area
      // width on either side of center, so it never crosses the net or
      // the outer sideline.
      var maxCardW = Math.min(nvzL - 10, 130);
      var cardW = Math.min(Math.max(firstName.length * 11 + 18, 80), maxCardW);

      // Drop shadow for circle
      s += '<ellipse cx="'+pos.cx+'" cy="'+(pos.cy+r+2)+'" rx="15" ry="3" fill="rgba(0,0,0,0.12)"/>';
      // Player circle
      s += '<circle cx="'+pos.cx+'" cy="'+pos.cy+'" r="'+r+'" fill="'+courtDark()+'" stroke="'+courtAccent()+'" stroke-width="2.5"/>';
      // Label inside circle (P1/P2/P3/P4) — sized to always fit inside the circle
      s += '<text x="'+pos.cx+'" y="'+(pos.cy+1)+'" fill="#fff" font-size="13" font-family="Bebas Neue,sans-serif" letter-spacing="0.5" text-anchor="middle" dominant-baseline="middle">'+pos.label+'</text>';
      // Name card — background and text invert together so contrast always holds:
      // dark mode = dark card + light text, light mode = white card + dark text
      var cardBg   = isLightMode() ? '#ffffff' : '#1a1a1a';
      var cardText = isLightMode() ? '#0a1a33' : '#ffffff';
      var cardX = pos.cx - cardW/2;
      cardX = Math.max(4, Math.min(cardX, VW - cardW - 4));
      var cardY = pos.cy + r + gap;
      s += '<rect x="'+cardX+'" y="'+cardY+'" width="'+cardW+'" height="'+cardH+'" rx="6" fill="'+cardBg+'" stroke="'+courtAccent()+'" stroke-width="1.5"/>';
      s += '<text x="'+(cardX+cardW/2)+'" y="'+(cardY+17)+'" fill="'+cardText+'" font-size="17" font-family="Rajdhani,sans-serif" font-weight="700" text-anchor="middle" dominant-baseline="middle">'+firstName+'</text>';
      s += '<text x="'+(cardX+cardW/2)+'" y="'+(cardY+30)+'" fill="'+courtAccent()+'" font-size="10" font-family="Rajdhani,sans-serif" font-weight="700" letter-spacing="1.2" text-anchor="middle" dominant-baseline="middle">TEAM '+pos.team+'</text>';
    });
  }

  s += '</svg>';
  return '<div class="cv-court-outer" style="display:flex;align-items:stretch;background:#fff;">'+s+'</div>';
}

function renderCourts(){
  var con = document.getElementById('courts-container');
  con.className = 'courts-grid-wrap';
  validateQueue();
  expireOldIsolationGroups();
  var avail = availableQueue();

  // ── Build an accurate "who's actually next" preview ──────────────────────
  // Walking through idle courts in order and simulating pickNextFour() for
  // each one (removing the players it would pick before simulating the
  // next court) so every court's sidebar shows genuinely different,
  // accurate upcoming players instead of a static "first 4 in queue"
  // repeated identically on every card. This is a PURE SIMULATION — it
  // operates on a local copy (simQueue) and never touches S.queue, S.courts,
  // or any player's real status. Nothing here can reset or rearrange an
  // actual live match.
  var idleCourtIndices = [];
  S.courts.forEach(function(c,i){ if(!c.match && !c.heldOpen) idleCourtIndices.push(i); });
  var courtPreview = {}; // courtIdx -> {teamA, teamB, ids} or null
  var simQueue = avail.slice();
  idleCourtIndices.forEach(function(idx){
    var result = pickNextFourFromPool(simQueue, false, true);
    courtPreview[idx] = result;
    if(result){
      result.ids.forEach(function(id){
        var pos = simQueue.indexOf(id);
        if(pos>-1) simQueue.splice(pos,1);
      });
    }
  });
  // Whatever's left in simQueue after every idle court has a predicted
  // match is the genuine "waiting / up next after that" pool.
  var trueRemainder = simQueue;

  con.innerHTML = S.courts.map(function(court, i){
    var waitCount = avail.length;
    var preview = courtPreview[i]; // null if court is live/held, or no match found

    // This specific court's predicted next 4 (accurate to matchmaking logic)
    var nextFourIds = preview ? preview.ids : [];
    // Sidebar "Queue" section: show what's left after ALL idle courts get filled
    var afterAllIdle = trueRemainder;

    // ── SIDEBAR HTML ──
    var sidebarHTML =
      '<div class="cv-sidebar">'
      +'<div>'
      +'<div class="cv-sidebar-section-title">Next Up'+(nextFourIds.length?' &mdash; This Court':'')+'</div>'
      +(nextFourIds.length
        ? nextFourIds.map(function(id,ni){
            var p=getP(id);if(!p)return'';
            return '<div class="cv-next-row"><span class="cv-next-pos">'+(ni+1)+'</span><span class="cv-next-name">'+p.name+'</span></div>';
          }).join('')
        : '<div class="cv-sidebar-empty">'+(court.match?'In progress':court.heldOpen?'Held open':'Waiting for players')+'</div>')
      +'<div class="cv-waiting-count">Waiting: '+waitCount+'</div>'
      +'</div>'
      +'<div class="cv-sidebar-divider"></div>'
      +'<div>'
      +'<div class="cv-sidebar-section-title">Queue</div>'
      +(afterAllIdle.length
        ? afterAllIdle.slice(0,5).map(function(id,ni){
            var p=getP(id);if(!p)return'';
            return '<div class="cv-next-row"><span class="cv-next-pos">'+(ni+1)+'</span><span class="cv-next-name">'+p.name+'</span></div>';
          }).join('')+(afterAllIdle.length>5?'<div style="font-size:10px;color:var(--gray);margin-top:4px">+'+(afterAllIdle.length-5)+' more</div>':'')
        : '<div class="cv-sidebar-empty">No players<br>in queue</div>')
      +'</div>'
      +'</div>';

    // ── IDLE COURT ──
    if(!court.match){
      var leftover = avail.length % 4;
      var isIncomplete = leftover>0 && !court.heldOpen && S.courts.every(function(c){return !c.match || c===court});
      // Simplify: show incomplete state whenever this is the first idle court AND there's a floating remainder
      var firstIdleIdx = S.courts.findIndex(function(c){return !c.match && !c.heldOpen});
      isIncomplete = leftover>0 && i===firstIdleIdx;
      return '<div class="court-visual-card'+(isIncomplete?' incomplete':'')+'" id="cvc-'+i+'">'
        +'<div class="cv-header">'
        +'<span class="cv-court-label">Court '+court.id+'</span>'
        +(court.heldOpen?'<span class="cv-idle-badge" style="color:var(--gold)">&#9208; Held Open</span>':isIncomplete?'<span class="cv-idle-badge" style="color:var(--gold)">&#9888; Waiting for '+(4-leftover)+' Player'+(4-leftover===1?'':'s')+'</span>':'<span class="cv-idle-badge">Idle</span>')
        +'</div>'
        +(isIncomplete?'<div class="cv-incomplete-banner">&#9888; '+leftover+' player'+(leftover===1?'':'s')+' waiting &mdash; need '+(4-leftover)+' more to start a match</div>':'')
        +'<div class="cv-body">'
        +'<div style="flex:1;">'
        +buildCourtHTML(null, i)
        +'<div class="cv-idle-body" style="padding:14px 0 0;display:flex;flex-direction:column;gap:8px">'
        +'<button class="cv-idle-assign" data-idx="'+i+'">+ Assign Next Players</button>'
        +(isIncomplete?'<button class="cv-idle-assign" style="border-color:var(--gold);color:var(--gold)" data-fillidx="'+i+'">&#9888; Add Fill Player</button>':'')
        +'</div>'
        +'</div>'
        +sidebarHTML
        +'</div>'
        +'</div>';
    }

    // ── LIVE COURT ──
    var isC = court.match.isChallenge;
    var pA1 = getP(court.match.teamA[0]), pA2 = getP(court.match.teamA[1]);
    var pB1 = getP(court.match.teamB[0]), pB2 = getP(court.match.teamB[1]);
    var nameA1 = pA1?pA1.name.split(' ')[0]:'?';
    var nameA2 = pA2?pA2.name.split(' ')[0]:'?';
    var nameB1 = pB1?pB1.name.split(' ')[0]:'?';
    var nameB2 = pB2?pB2.name.split(' ')[0]:'?';

    return '<div class="court-visual-card '+(isC?'challenge-live':'live')+'" id="cvc-'+i+'">'
      // ── Header
      +'<div class="cv-header">'
      +'<span class="cv-court-label">Court '+court.id+'</span>'
      +'<div class="cv-badges">'
      +(isC?'<span class="cv-challenge-badge">CHALLENGE</span>':'')
      +'<span class="cv-live-badge">Live</span>'
      +'<span class="cv-timer-badge" id="tmr-'+i+'">00:00</span>'
      +'</div>'
      +'</div>'
      // ── Body: court + sidebar
      +'<div class="cv-body">'
      +'<div style="flex:1;">'
      +buildCourtHTML(court.match, i)
      +'</div>'
      +sidebarHTML
      +'</div>'
      // ── Live Scoreboard
      +'<div class="cv-scoreboard">'      +'<div class="cv-score-side">'      +'<div class="cv-score-team-lbl">Team A</div>'      +'<div class="cv-score-players">'+nameA1+' &amp; '+nameA2+'</div>'      +'<div class="cv-score-num" id="live-score-a-'+court.id+'">'+((S.liveScores[court.id]||{a:0}).a)+'</div>'      +'<div class="cv-score-btns"><button class="cv-score-dec" onclick="decScore('+court.id+',\'a\')">&#8722;</button><button class="cv-score-inc" onclick="incScore('+court.id+',\'a\')">+</button></div>'      +'</div>'      +'<div class="cv-score-divider"><div class="cv-score-dash">—</div><div class="cv-score-matchtime" id="tmr2-'+i+'">00:00</div><div class="cv-score-label">Match Time</div></div>'      +'<div class="cv-score-side">'      +'<div class="cv-score-team-lbl">Team B</div>'      +'<div class="cv-score-players">'+nameB1+' &amp; '+nameB2+'</div>'      +'<div class="cv-score-num" id="live-score-b-'+court.id+'">'+((S.liveScores[court.id]||{b:0}).b)+'</div>'      +'<div class="cv-score-btns"><button class="cv-score-dec" onclick="decScore('+court.id+',\'b\')">&#8722;</button><button class="cv-score-inc" onclick="incScore('+court.id+',\'b\')">+</button></div>'      +'</div>'      +'</div>'      // ── Win buttons row
      +'<div class="cv-win-row">'
      +'<button class="cv-win-btn team-a cv-win-a" data-idx="'+i+'">'
      +'<span class="cv-win-btn-check">&#10003;</span> Team A Won'
      +'</button>'
      +'<div class="cv-match-time-center">'
      +'<div class="cv-match-time-label">Match Time</div>'
      +'<div class="cv-match-time-val" id="tmr2-'+i+'">00:00</div>'
      +'</div>'
      +'<button class="cv-win-btn team-b cv-win-b" data-idx="'+i+'">'
      +'<span class="cv-win-btn-check">&#10003;</span> Team B Won'
      +'</button>'
      +'</div>'
      // ── Action row
      +'<div class="cv-action-row">'
      +'<button class="cv-action-btn end open-endgame" data-idx="'+i+'">&#9646;&#9646; End Game</button>'
      +'<button class="cv-action-btn sub open-replace" data-idx="'+i+'">&#8644; Sub Player</button>'
      +'</div>'
      +'</div>';
  }).join('');


  // Wire up all court buttons
  con.querySelectorAll('.cv-idle-assign[data-idx]').forEach(function(btn){btn.addEventListener('click',function(){var idx=parseInt(this.getAttribute('data-idx'));S.courts[idx].heldOpen=false;assignCourt(idx);renderAll()})});
  con.querySelectorAll('.cv-idle-assign[data-fillidx]').forEach(function(btn){btn.addEventListener('click',function(){openFillModalForCourt(parseInt(this.getAttribute('data-fillidx')))})});
  con.querySelectorAll('.cv-win-a').forEach(function(btn){btn.addEventListener('click',function(){recordWinDirect(parseInt(this.getAttribute('data-idx')),'A')})});
  con.querySelectorAll('.cv-win-b').forEach(function(btn){btn.addEventListener('click',function(){recordWinDirect(parseInt(this.getAttribute('data-idx')),'B')})});
  // open-score removed — win buttons go direct
  con.querySelectorAll('.open-endgame').forEach(function(btn){btn.addEventListener('click',function(){openEndGameModal(parseInt(this.getAttribute('data-idx')))})});
  con.querySelectorAll('.open-replace').forEach(function(btn){btn.addEventListener('click',function(){openReplaceModal(parseInt(this.getAttribute('data-idx')))})});

  // Next 5 upcoming matches preview panel
  var n5panel=document.getElementById('next5-panel');
  var n5list=document.getElementById('next5-list');
  try {
    var next5=previewUpcoming(5);
    if(n5panel && n5list){
      if(next5.length){
        n5panel.style.display='';
        n5list.innerHTML=next5.map(function(m,i){
          var ta=m.teamA.map(function(id){return getP(id)?getP(id).name.split(' ')[0]:'?'}).join(' & ');
          var tb=m.teamB.map(function(id){return getP(id)?getP(id).name.split(' ')[0]:'?'}).join(' & ');
          return '<div class="npm-row"><div class="npm-num">'+(i+1)+'</div><div class="npm-team">'+ta+'</div><div class="npm-vs">VS</div><div class="npm-team" style="text-align:right">'+tb+'</div></div>';
        }).join('');
      } else {
        n5panel.style.display='none';
      }
    }
  } catch(e) { if(n5panel) n5panel.style.display='none'; }
}

function previewNextMatches(){
  var sim={queue:S.queue.slice(),courts:S.courts.map(function(c){return{match:c.match,id:c.id}})};
  var results=[];
  for(var slot=0;slot<S.courts.length;slot++){
    if(sim.courts[slot].match)continue;
    var pl=[];sim.courts.forEach(function(c){if(c.match)pl=pl.concat(c.match.teamA,c.match.teamB)});
    var avail=sim.queue.filter(function(id){return pl.indexOf(id)===-1});
    if(avail.length<4)break;
    var four=avail.slice(0,4);
    var splits=[{teamA:[four[0],four[1]],teamB:[four[2],four[3]]},{teamA:[four[0],four[2]],teamB:[four[1],four[3]]},{teamA:[four[0],four[3]],teamB:[four[1],four[2]]}];
    var best=splits[0],bs=Infinity;
    splits.forEach(function(s){var sc=getPS(s.teamA[0],s.teamA[1])*4+getPS(s.teamB[0],s.teamB[1])*4+getOS(s.teamA[0],s.teamB[0])+getOS(s.teamA[0],s.teamB[1])+getOS(s.teamA[1],s.teamB[0])+getOS(s.teamA[1],s.teamB[1]);if(sc<bs){bs=sc;best=s}});
    results.push({courtId:slot+1,teamA:best.teamA,teamB:best.teamB});
    sim.courts[slot].match={teamA:best.teamA,teamB:best.teamB};
    four.forEach(function(id){var i=sim.queue.indexOf(id);if(i>-1)sim.queue.splice(i,1)});
  }
  return results;
}

// Preview upcoming N matches across all idle + simulated freed courts
function previewUpcoming(n){
  validateQueue();
  var simQueue=S.queue.slice();
  var simCourts=S.courts.map(function(c){return{match:c.match,id:c.id}});
  var results=[];
  var maxTries=n+S.courts.length;
  for(var tries=0;tries<maxTries&&results.length<n;tries++){
    for(var slot=0;slot<simCourts.length&&results.length<n;slot++){
      if(simCourts[slot].match)continue;
      var pl=[];simCourts.forEach(function(c){if(c.match)pl=pl.concat(c.match.teamA,c.match.teamB)});
      var avail=simQueue.filter(function(id){return pl.indexOf(id)===-1});
      if(avail.length<4)continue;
      var cands=avail.slice(0,Math.min(avail.length,8));
      var bm=null,bs=Infinity;
      for(var i=0;i<cands.length;i++)for(var j=i+1;j<cands.length;j++)for(var k=j+1;k<cands.length;k++)for(var l=k+1;l<cands.length;l++){
        var four=[cands[i],cands[j],cands[k],cands[l]];
        var sps=[{teamA:[four[0],four[1]],teamB:[four[2],four[3]]},{teamA:[four[0],four[2]],teamB:[four[1],four[3]]},{teamA:[four[0],four[3]],teamB:[four[1],four[2]]}];
        sps.forEach(function(s){var sc=getPS(s.teamA[0],s.teamA[1])*5+getPS(s.teamB[0],s.teamB[1])*5+getOS(s.teamA[0],s.teamB[0])+getOS(s.teamA[0],s.teamB[1])+getOS(s.teamA[1],s.teamB[0])+getOS(s.teamA[1],s.teamB[1]);if(sc<bs){bs=sc;bm={teamA:s.teamA,teamB:s.teamB,ids:four}}});
      }
      if(!bm)continue;
      results.push({courtId:simCourts[slot].id,teamA:bm.teamA,teamB:bm.teamB});
      simCourts[slot].match={teamA:bm.teamA,teamB:bm.teamB};
      bm.ids.forEach(function(id){var i=simQueue.indexOf(id);if(i>-1)simQueue.splice(i,1)});
    }
  }
  return results;
}

function renderQueue(){
  var playing=playingIds(),avail=availableQueue();
  var el=document.getElementById('full-queue-list');
  document.getElementById('queue-total').textContent=S.queue.length+playing.length;
  var html='';
  if(playing.length){
    html+='<div class="q-divider">On Court &bull; '+playing.length+'</div>';
    playing.forEach(function(id){var p=getP(id);if(!p)return;var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
      html+='<div class="playing-row"><div class="q-avatar" style="border-color:var(--red2);color:var(--red2)">'+ini+'</div><div class="q-info"><div class="q-name">'+p.name+'</div><div class="q-meta">'+skillTag(p.skill)+'<span class="status-tag playing">On Court</span></div></div><div style="font-family:\'Bebas Neue\',sans-serif;font-size:14px;color:var(--gray2)">'+p.played+'G</div></div>'});
  }
  if(avail.length>=4){
    html+='<div class="q-divider">Up Next &uarr;</div>';
    avail.slice(0,4).forEach(function(id,i){var p=getP(id);if(!p)return;var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
      html+='<div class="q-row"><div class="q-pos-num next">'+(i+1)+'</div><div class="q-avatar up-next">'+ini+'</div><div class="q-info"><div class="q-name">'+p.name+'</div><div class="q-meta">'+skillTag(p.skill)+(p.lastResult==='won'?'<span class="status-tag won">Just Won</span>':p.lastResult==='lost'?'<span class="status-tag lost">Just Lost</span>':'<span class="status-tag fresh">Fresh</span>')+'</div></div><div style="font-family:\'Bebas Neue\',sans-serif;font-size:14px;color:var(--gray2)">'+p.played+'G</div></div>'});
  }
  if(avail.length>4){
    html+='<div class="q-divider">Waiting &darr; '+(avail.length-4)+'</div>';
    avail.slice(4).forEach(function(id,i){var p=getP(id);if(!p)return;var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
      html+='<div class="q-row"><div class="q-pos-num">'+(i+5)+'</div><div class="q-avatar">'+ini+'</div><div class="q-info"><div class="q-name">'+p.name+'</div><div class="q-meta">'+skillTag(p.skill)+(p.lastResult==='won'?'<span class="status-tag won">Just Won</span>':p.lastResult==='lost'?'<span class="status-tag lost">Just Lost</span>':'<span class="status-tag fresh">Fresh</span>')+'</div></div><div style="font-family:\'Bebas Neue\',sans-serif;font-size:14px;color:var(--gray2)">'+p.played+'G</div></div>'});
  }
  if(!playing.length&&!avail.length)html='<div class="empty">No players yet. Add players in Admin.</div>';
  el.innerHTML=html;
}

function renderHistory(){
  var tbody=document.getElementById('history-tbody');
  var empty=document.getElementById('history-empty');
  document.getElementById('history-count').textContent=S.matchHistory.length;
  if(!S.matchHistory.length){tbody.innerHTML='';empty.style.display='block';return}
  empty.style.display='none';
  tbody.innerHTML=[...S.matchHistory].reverse().map(function(m){
    var pA=m.teamA.map(function(id){return getP(id)?getP(id).name:id}).join(' / ');
    var pB=m.teamB.map(function(id){return getP(id)?getP(id).name:id}).join(' / ');
    var wTeam=m.winner==='A'?pA:pB;
    return '<tr>'
      +'<td><span class="match-num">#'+pad3(m.matchNum)+'</span>'+(m.isChallenge?'<span class="challenge-tag" style="margin-left:4px;font-size:8px">C</span>':'')+'</td>'
      +'<td style="color:var(--gray);font-size:12px">'+fmtDate(m.date)+'</td>'
      +'<td style="color:var(--gray);font-size:12px">'+fmtTime(m.date)+'</td>'
      +'<td style="color:var(--blue);font-size:12px">C'+m.courtId+'</td>'
      +'<td style="font-size:13px">'+pA+'</td>'
      +'<td style="font-size:13px">'+pB+'</td>'
      +'<td><span class="score-badge">'+m.scoreA+'-'+m.scoreB+'</span></td>'
      +'<td><span class="winner-badge">'+wTeam+'</span></td>'
      +'<td style="color:var(--gray);font-size:12px">'+(m.duration>0?m.duration+'m':'—')+'</td>'
      +'</tr>';
  }).join('');
}

function renderPlayers(){
  var grid=document.getElementById('players-grid');if(!grid)return;
  grid.innerHTML=nonArchivedPlayers().map(function(p){
    var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
    var pct=p.played?Math.round(p.wins/p.played*100):0;
    return '<div class="card" style="cursor:pointer;text-align:center;padding:16px" data-pid="'+p.id+'">'
      +'<div class="profile-avatar" style="margin:0 auto 8px">'+ini+'</div>'
      +'<div style="font-size:15px;font-weight:700;margin-bottom:4px">'+p.name+'</div>'+skillTag(p.skill)
      +'<div style="display:flex;justify-content:center;gap:16px;margin-top:10px">'
      +'<div><div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:var(--green)">'+p.wins+'</div><div style="font-size:10px;color:var(--gray)">WINS</div></div>'
      +'<div><div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px;color:var(--red2)">'+p.losses+'</div><div style="font-size:10px;color:var(--gray)">LOSSES</div></div>'
      +'<div><div style="font-family:\'Bebas Neue\',sans-serif;font-size:22px">'+pct+'%</div><div style="font-size:10px;color:var(--gray)">WIN%</div></div>'
      +'</div></div>';
  }).join('')||'<div class="empty" style="grid-column:1/-1">No players yet</div>';
  grid.querySelectorAll('[data-pid]').forEach(function(card){card.addEventListener('click',function(){showPlayerProfile(this.getAttribute('data-pid'))})});
}

function showPlayerProfile(pid){
  var p=getP(pid);if(!p)return;
  document.getElementById('player-profile-view').style.display='none';
  document.getElementById('profile-detail').style.display='block';
  var ini=p.name.split(' ').map(function(w){return w[0]}).join('').slice(0,2);
  var pct=p.played?Math.round(p.wins/p.played*100):0;
  var avgPts=p.played?Math.round((p.totalPts||0)/p.played):0;
  var matchIds=p.matchIds||[];
  var recent=matchIds.slice(-10).reverse().map(function(mid){return S.matchHistory.find(function(m){return m.id===mid})}).filter(Boolean);
  var recentHtml=recent.map(function(m){
    var isW=m.winnerIds.indexOf(pid)>-1;
    var mySc=isW?(m.winner==='A'?m.scoreA:m.scoreB):(m.winner==='A'?m.scoreB:m.scoreA);
    var oppSc=isW?(m.winner==='A'?m.scoreB:m.scoreA):(m.winner==='A'?m.scoreA:m.scoreB);
    return '<span class="mini-result '+(isW?'w':'l')+'">'+(isW?'W':'L')+' '+mySc+'-'+oppSc+'</span>';
  }).join('');
  document.getElementById('profile-content').innerHTML=
    '<div class="card">'
    +'<div style="display:flex;align-items:center;gap:14px;margin-bottom:14px"><div class="profile-avatar">'+ini+'</div><div><div style="font-size:20px;font-weight:700">'+p.name+'</div>'+skillTag(p.skill)+'</div></div>'
    +'<div class="profile-stats">'
    +'<div class="pstat"><div class="pstat-val">'+p.played+'</div><div class="pstat-lbl">Played</div></div>'
    +'<div class="pstat"><div class="pstat-val" style="color:var(--green)">'+p.wins+'</div><div class="pstat-lbl">Wins</div></div>'
    +'<div class="pstat"><div class="pstat-val" style="color:var(--red2)">'+p.losses+'</div><div class="pstat-lbl">Losses</div></div>'
    +'<div class="pstat"><div class="pstat-val">'+pct+'%</div><div class="pstat-lbl">Win Rate</div></div>'
    +'<div class="pstat"><div class="pstat-val">'+avgPts+'</div><div class="pstat-lbl">Avg Pts</div></div>'
    +'<div class="pstat"><div class="pstat-val" style="color:var(--yellow)">'+(p.streak>0?'+'+p.streak:p.streak)+'</div><div class="pstat-lbl">Streak</div></div>'
    +'<div class="pstat"><div class="pstat-val" style="color:var(--gold)">'+(p.bestStreak||0)+'</div><div class="pstat-lbl">Best Streak</div></div>'
    +'<div class="pstat"><div class="pstat-val">'+matchIds.length+'</div><div class="pstat-lbl">Total</div></div>'
    +'</div>'
    +(recentHtml?'<div class="sec-title">Recent Results</div><div>'+recentHtml+'</div>':'')
    +'</div>';
}

function renderLeaderboard(){
  var sorted=nonArchivedPlayers().slice().sort(function(a,b){var ap=a.played?a.wins/a.played:0,bp=b.played?b.wins/b.played:0;return bp-ap||b.wins-a.wins});
  var el=document.getElementById('leaderboard-list');
  if(!sorted.length){el.innerHTML='<div class="empty">No players yet</div>';return}
  el.innerHTML=sorted.map(function(p,i){
    var pct=p.played?Math.round(p.wins/p.played*100):0;
    var rc=i===0?'rank-1':i===1?'rank-2':i===2?'rank-3':'rank-n';
    var str=p.streak>0?'<span class="streak-pos">&#9650;'+p.streak+'</span>':p.streak<0?'<span class="streak-neg">&#9660;'+Math.abs(p.streak)+'</span>':'&mdash;';
    return '<div class="lb-row" data-pid="'+p.id+'">'
      +'<div class="lb-rank '+rc+'">'+(i+1)+'</div>'
      +'<div style="flex:1"><div class="lb-name">'+p.name+'</div><div class="lb-sub">'+skillTag(p.skill)+'&nbsp;'+str+'</div></div>'
      +'<div class="lb-stats">'
      +'<div style="text-align:center"><span class="lb-stat-val" style="color:var(--green)">'+p.wins+'</span><div class="lb-stat-lbl">W</div></div>'
      +'<div style="text-align:center"><span class="lb-stat-val" style="color:var(--red2)">'+p.losses+'</span><div class="lb-stat-lbl">L</div></div>'
      +'<div class="bar-wrap" style="text-align:right"><span class="lb-stat-val">'+pct+'%</span><div class="bar-bg"><div class="bar-fill" style="width:'+pct+'%"></div></div></div>'
      +'</div></div>';
  }).join('');
  el.querySelectorAll('[data-pid]').forEach(function(row){row.addEventListener('click',function(){showPage('players');showPlayerProfile(this.getAttribute('data-pid'))})});
}

function renderAnalytics(){
  var sorted=nonArchivedPlayers().slice().sort(function(a,b){return b.wins-a.wins}).slice(0,10);
  var maxW=Math.max(1,...sorted.map(function(p){return p.wins}));
  var maxG=Math.max(1,...sorted.map(function(p){return p.played}));
  function bar(lbl,val,max){return '<div class="chart-bar-row"><div class="chart-bar-label">'+lbl+'</div><div class="chart-bar-track"><div class="chart-bar-fill" style="width:'+Math.round(val/max*100)+'%"></div></div><div class="chart-bar-val">'+val+'</div></div>'}
  document.getElementById('chart-wins').innerHTML=sorted.map(function(p){return bar(p.name,p.wins,maxW)}).join('')||'<div class="empty">No data</div>';
  document.getElementById('chart-games').innerHTML=sorted.slice().sort(function(a,b){return b.played-a.played}).map(function(p){return bar(p.name,p.played,maxG)}).join('')||'<div class="empty">No data</div>';
  var wrS=sorted.slice().sort(function(a,b){var ap=a.played?a.wins/a.played:0,bp=b.played?b.wins/b.played:0;return bp-ap});
  document.getElementById('chart-winrate').innerHTML=wrS.map(function(p){var pct=p.played?Math.round(p.wins/p.played*100):0;return bar(p.name,pct,100)}).join('')||'<div class="empty">No data</div>';
  var cids=Object.keys(S.courtUsage);var maxC=Math.max(1,...cids.map(function(k){return S.courtUsage[k]}));
  document.getElementById('chart-courts').innerHTML=cids.map(function(k){return bar('Court '+k,S.courtUsage[k],maxC)}).join('')||'<div class="empty">No matches yet</div>';
}

function renderSession(){
  var elapsed=Math.round((Date.now()-S.sessionStart)/60000);
  var timeStr=(Math.floor(elapsed/60)>0?Math.floor(elapsed/60)+'h ':'')+elapsed%60+'m';
  var topW=S.players.slice().sort(function(a,b){return b.wins-a.wins})[0];
  var topStr=S.players.slice().sort(function(a,b){return(b.bestStreak||0)-(a.bestStreak||0)})[0];
  var topA=S.players.slice().sort(function(a,b){return b.played-a.played})[0];
  var d=new Date();
  document.getElementById('session-stats-row').innerHTML=[
    {v:d.toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'}),l:'Date'},
    {v:S.players.length,l:'Players'},{v:S.numCourts,l:'Courts'},
    {v:S.currentSession.length,l:'Session Games'},{v:S.matchHistory.length,l:'Total Games'},{v:timeStr,l:'Play Time'}
  ].map(function(s){return'<div class="stat-card"><div class="stat-val" style="font-size:18px">'+s.v+'</div><div class="stat-lbl">'+s.l+'</div></div>'}).join('');
  document.getElementById('session-leaders').innerHTML='<div class="report-box">'
    +'<div class="report-row"><span class="report-key">Most Wins</span><span class="report-val" style="color:var(--gold)">'+(topW?topW.name+' &bull; '+topW.wins+'W':'—')+'</span></div>'
    +'<div class="report-row"><span class="report-key">Best Streak</span><span class="report-val" style="color:var(--green)">'+(topStr&&topStr.bestStreak?topStr.name+' &bull; '+topStr.bestStreak+' in a row':'—')+'</span></div>'
    +'<div class="report-row"><span class="report-key">Most Active</span><span class="report-val" style="color:var(--blue)">'+(topA?topA.name+' &bull; '+topA.played+' games':'—')+'</span></div>'
    +'</div>';
  document.getElementById('session-list').innerHTML=S.sessionHistory.slice().reverse().map(function(sess){
    return'<div class="report-box"><div class="report-row"><span class="report-key">'+new Date(sess.date).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})+'</span><span class="report-val">'+sess.matchCount+' matches &bull; '+sess.playerCount+' players</span></div></div>';
  }).join('')||'<div class="empty">No previous sessions</div>';
}

function renderAdmin(){
  var active=nonArchivedPlayers();
  document.getElementById('roster-count').textContent=active.length;
  var el=document.getElementById('roster-list');
  if(!active.length){el.innerHTML='<div class="empty">No players added</div>';return}
  el.innerHTML=active.map(function(p){
    return '<div class="roster-row" data-pid="'+p.id+'">'+skillTag(p.skill)+'<span class="roster-name">'+p.name+(p.isFlex?'<span class="flex-badge">Flex</span>':'')+(p.isSub?'<span class="sub-badge">Sub</span>':'')+'</span><span class="roster-stats">'+p.wins+'W–'+p.losses+'L</span><button class="remove-btn" data-id="'+p.id+'" title="Remove">&times;</button></div>';
  }).join('');
  el.querySelectorAll('.remove-btn').forEach(function(btn){btn.addEventListener('click',function(e){e.stopPropagation();removePlayer(this.getAttribute('data-id'))})});
  el.querySelectorAll('[data-pid]').forEach(function(row){row.addEventListener('click',function(){showPage('players');showPlayerProfile(this.getAttribute('data-pid'))})});
}

function buildTVMiniCourt(match){
  var W=220,H=100,midX=W/2;
  var nvzL=midX-W*0.159,nvzR=midX+W*0.159,midY=H/2;
  var acc=courtAccent(), dark=courtDark(), postFill=courtPostFill();
  var s='<svg viewBox="0 0 '+W+' '+H+'" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%;height:auto">';
  s+='<rect x="0" y="0" width="'+W+'" height="'+H+'" fill="#fff"/>';
  s+='<rect x="0" y="0" width="'+W+'" height="'+H+'" fill="none" stroke="'+acc+'" stroke-width="2"/>';
  s+='<line x1="'+nvzL+'" y1="0" x2="'+nvzL+'" y2="'+H+'" stroke="'+acc+'" stroke-width="1.2"/>';
  s+='<line x1="'+nvzR+'" y1="0" x2="'+nvzR+'" y2="'+H+'" stroke="'+acc+'" stroke-width="1.2"/>';
  s+='<line x1="0" y1="'+midY+'" x2="'+nvzL+'" y2="'+midY+'" stroke="'+acc+'" stroke-width="1.2"/>';
  s+='<line x1="'+nvzR+'" y1="'+midY+'" x2="'+W+'" y2="'+midY+'" stroke="'+acc+'" stroke-width="1.2"/>';
  s+='<rect x="'+(midX-2)+'" y="-2" width="4" height="'+(H+4)+'" fill="'+courtCardText()+'" rx="2"/>';
  s+='<circle cx="'+midX+'" cy="-1" r="3" fill="'+postFill+'"/>';
  s+='<circle cx="'+midX+'" cy="'+(H+1)+'" r="3" fill="'+postFill+'"/>';
  if(match){
    var pos=[
      {pid:match.teamA[0],label:'P1',cx:Math.round(nvzL*0.35),cy:Math.round(H*0.28)},
      {pid:match.teamA[1],label:'P2',cx:Math.round(nvzL*0.35),cy:Math.round(H*0.72)},
      {pid:match.teamB[0],label:'P3',cx:Math.round(nvzR+(W-nvzR)*0.65),cy:Math.round(H*0.28)},
      {pid:match.teamB[1],label:'P4',cx:Math.round(nvzR+(W-nvzR)*0.65),cy:Math.round(H*0.72)}
    ];
    pos.forEach(function(p){
      s+='<circle cx="'+p.cx+'" cy="'+p.cy+'" r="9" fill="'+dark+'" stroke="'+acc+'" stroke-width="1.5"/>';
      s+='<text x="'+p.cx+'" y="'+(p.cy+1)+'" fill="#fff" font-size="7" font-family="Bebas Neue,sans-serif" letter-spacing="0.5" text-anchor="middle" dominant-baseline="middle">'+p.label+'</text>';
    });
  }
  s+='</svg>';
  return s;
}

function renderTV(){

  var now=new Date();
  // Clock
  var tc=document.getElementById('tv-clock');
  if(tc)tc.textContent=now.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',second:'2-digit',hour12:true});
  var td=document.getElementById('tv-date');
  if(td)td.textContent=now.toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric'});

  // ── COURTS ──
  var tvc=document.getElementById('tv-courts');
  if(tvc){
    tvc.innerHTML=S.courts.map(function(court,i){
      if(!court.match){
        return '<div class="tv-court-card idle">'
          +'<div class="tv-court-hdr"><span class="tv-court-num">Court '+court.id+'</span><span class="tv-idle-lbl">Idle</span></div>'
          +'<div class="tv-court-body-row">'
          +'<div class="tv-team-panel"><div style="font-size:12px;color:var(--gray);font-style:italic">Waiting</div></div>'
          +'<div class="tv-mini-court-wrap">'+buildTVMiniCourt(null)+'</div>'
          +'<div class="tv-team-panel"><div style="font-size:12px;color:var(--gray);font-style:italic">for players</div></div>'
          +'</div></div>';
      }
      var isC=court.match.isChallenge;
      var ls=S.liveScores[court.id]||{a:0,b:0};
      var pA1=getP(court.match.teamA[0]),pA2=getP(court.match.teamA[1]);
      var pB1=getP(court.match.teamB[0]),pB2=getP(court.match.teamB[1]);
      var nameA1=pA1?pA1.name:'?', nameA2=pA2?pA2.name:'?';
      var nameB1=pB1?pB1.name:'?', nameB2=pB2?pB2.name:'?';
      var elapsed=court.startTime?Math.floor((Date.now()-court.startTime)/1000):0;
      var timer=pad(Math.floor(elapsed/60))+':'+pad(elapsed%60);
      var aLead=ls.a>ls.b,bLead=ls.b>ls.a;
      return '<div class="tv-court-card live">'
        +'<div class="tv-court-hdr">'
        +'<span class="tv-court-num">Court '+court.id+(isC?' &#9876;':'')+'</span>'
        +'<div class="tv-court-badges">'
        +(isC?'<span style="font-size:9px;padding:2px 7px;border-radius:20px;background:var(--gold);color:#000;font-family:Bebas Neue,sans-serif;letter-spacing:1px">CHALLENGE</span>':'')
        +'<span class="tv-live-dot">Live</span>'
        +'</div>'
        +'</div>'
        +'<div class="tv-court-body-row">'
        +'<div class="tv-team-panel">'
        +'<div class="tv-team-label">Team A</div>'
        +'<div class="tv-player-names">'
        +'<div class="tv-player-name">'+nameA1+'</div>'
        +'<div class="tv-player-name">'+nameA2+'</div>'
        +'</div>'
        +'<div class="tv-big-score'+(aLead?' lead':bLead?' trail':'')+'" id="tv-sa-'+court.id+'">'+ls.a+'</div>'
        +'</div>'
        +'<div class="tv-mini-court-wrap">'+buildTVMiniCourt(court.match)+'</div>'
        +'<div class="tv-team-panel">'
        +'<div class="tv-team-label">Team B</div>'
        +'<div class="tv-player-names">'
        +'<div class="tv-player-name">'+nameB1+'</div>'
        +'<div class="tv-player-name">'+nameB2+'</div>'
        +'</div>'
        +'<div class="tv-big-score'+(bLead?' lead':aLead?' trail':'')+'" id="tv-sb-'+court.id+'">'+ls.b+'</div>'
        +'</div>'
        +'</div>'
        +'<div class="tv-court-footer">'
        +'<span style="font-size:9px;color:var(--gray);letter-spacing:1px;text-transform:uppercase">Match Time</span>'
        +'<span class="tv-court-footer-timer" id="tv-tmr2-'+i+'">'+timer+'</span>'
        +'</div>'
        +'</div>';
    }).join('');
  }

  // ── QUEUE — Next Up with team grouping ──
  var availAll=availableQueue();
  var tvq=document.getElementById('tv-queue');
  if(tvq){
    var qHtml='';
    if(availAll.length>=4){
      var four=availAll.slice(0,4);
      var splits=[{teamA:[four[0],four[1]],teamB:[four[2],four[3]]},{teamA:[four[0],four[2]],teamB:[four[1],four[3]]},{teamA:[four[0],four[3]],teamB:[four[1],four[2]]}];
      var bs=Infinity,bsplit=splits[0];
      splits.forEach(function(s){var sc=getPS(s.teamA[0],s.teamA[1])*4+getPS(s.teamB[0],s.teamB[1])*4+getOS(s.teamA[0],s.teamB[0])+getOS(s.teamA[0],s.teamB[1])+getOS(s.teamA[1],s.teamB[0])+getOS(s.teamA[1],s.teamB[1]);if(sc<bs){bs=sc;bsplit=s}});
      var tA=bsplit.teamA.map(function(id){var p=getP(id);return p?p.name.split(' ')[0]:'?'}).join(' & ');
      var tB=bsplit.teamB.map(function(id){var p=getP(id);return p?p.name.split(' ')[0]:'?'}).join(' & ');
      qHtml+='<div class="tv-nextup-box"><div class="tv-nextup-lbl">&#9650; Up Next</div><div class="tv-nextup-vs"><div class="tv-nextup-team">'+tA+'</div><div class="tv-nextup-sep">vs</div><div class="tv-nextup-team" style="text-align:right">'+tB+'</div></div></div>';
    }
    if(availAll.length>4){
      qHtml+=availAll.slice(4,10).map(function(id,i){var p=getP(id);if(!p)return'';return'<div class="tv-q-row"><div class="tv-q-pos">'+(i+5)+'</div><div class="tv-q-name">'+p.name+'</div></div>'}).join('');
    }
    tvq.innerHTML=qHtml||'<div class="empty" style="padding:10px;font-size:12px">Queue empty</div>';
  }

  // ── LEADERBOARD ──
  var tvlb=document.getElementById('tv-lb');
  if(tvlb){
    var lbs=nonArchivedPlayers().slice().sort(function(a,b){var ap=a.played?a.wins/a.played:0,bp=b.played?b.wins/b.played:0;return bp-ap||b.wins-a.wins}).slice(0,8);
    tvlb.innerHTML=lbs.map(function(p,i){
      var pct=p.played?Math.round(p.wins/p.played*100):0;
      return '<div class="tv-lb-row"><div class="tv-lb-rank">'+(i+1)+'</div><div class="tv-lb-name">'+p.name+'</div><div class="tv-lb-stat">'+p.wins+'W '+pct+'%</div></div>';
    }).join('')||'<div class="empty" style="padding:10px;font-size:12px">No data</div>';
  }

  // ── RECENT RESULTS ──
  var tvr=document.getElementById('tv-recent');
  if(tvr){
    var recent=S.matchHistory.slice(-5).reverse();
    tvr.innerHTML=recent.map(function(m){
      var wN=m.winnerIds.map(function(id){return getP(id)?getP(id).name.split(' ')[0]:id}).join(' & ');
      var lN=m.loserIds.map(function(id){return getP(id)?getP(id).name.split(' ')[0]:id}).join(' & ');
      var wS=m.winner==='A'?m.scoreA:m.scoreB,lS=m.winner==='A'?m.scoreB:m.scoreA;
      return '<div class="tv-result-row">'
        +'<div class="tv-result-court">Court '+m.courtId+(m.isChallenge?' &#9876;':'')+'</div>'
        +'<div class="tv-result-text">'+wN+' def. '+lN+'</div>'
        +'<div class="tv-result-score">'+wS+' — '+lS+'</div>'
        +'</div>'
    }).join('')||'<div class="empty" style="padding:10px;font-size:12px">No results yet</div>';
  }

  // Update timers in TV courts
  S.courts.forEach(function(court,i){
    if(!court.match||!court.startTime)return;
    var s=Math.floor((Date.now()-court.startTime)/1000);
    var ts=pad(Math.floor(s/60))+':'+pad(s%60);
    var t1=document.getElementById('tv-tmr-'+i);if(t1)t1.textContent=ts;
    var t2=document.getElementById('tv-tmr2-'+i);if(t2)t2.textContent=ts;
    var sa=document.getElementById('tv-sa-'+court.id);
    var sb=document.getElementById('tv-sb-'+court.id);
    var ls=S.liveScores[court.id]||{a:0,b:0};
    if(sa){sa.textContent=ls.a;sa.className='tv-score-num'+(ls.a>ls.b?' lead':ls.a<ls.b?' trail':'');}
    if(sb){sb.textContent=ls.b;sb.className='tv-score-num'+(ls.b>ls.a?' lead':ls.b<ls.a?' trail':'');}
  });
}

setInterval(function(){if(document.getElementById('page-tv').classList.contains('active'))renderTV()},1000);

// ── EXPORT ─────────────────────────────────────────────────────────────────────
function exportCSV(){
  var rows=[['Match#','Date','Time','Court','Team A','Team B','Score A','Score B','Winner','Duration(min)','Challenge']];
  S.matchHistory.forEach(function(m){
    var pA=m.teamA.map(function(id){return getP(id)?getP(id).name:id}).join(' & ');
    var pB=m.teamB.map(function(id){return getP(id)?getP(id).name:id}).join(' & ');
    var wN=m.winnerIds.map(function(id){return getP(id)?getP(id).name:id}).join(' & ');
    rows.push([pad3(m.matchNum),fmtDate(m.date),fmtTime(m.date),'Court '+m.courtId,pA,pB,m.scoreA,m.scoreB,wN,m.duration,m.isChallenge?'Yes':'']);
  });
  var csv=rows.map(function(r){return r.map(function(c){return'"'+String(c).replace(/"/g,'""')+'"'}).join(',')}).join('\n');
  var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));a.download='InitialDink_Matches.csv';a.click();
  toast('CSV exported!');
}

function exportPDF(mode){
  var doc=new window.jspdf.jsPDF({orientation:'portrait',unit:'mm',format:'a4'});
  var y=15,lm=15,pw=180;
  doc.setFillColor(10,10,10);doc.rect(0,0,210,297,'F');
  doc.setFont('helvetica','bold');doc.setFontSize(24);doc.setTextColor(232,0,28);doc.text('INITIAL DINK',lm,y);y+=8;
  doc.setFontSize(10);doc.setTextColor(136,136,136);doc.text(new Date().toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric',year:'numeric'}),lm,y);y+=5;
  doc.text('Created by Jesse Quiroz',lm,y);y+=10;
  if(mode==='session'||mode==='full'){
    doc.setFontSize(13);doc.setTextColor(240,240,240);doc.text('SESSION SUMMARY',lm,y);y+=6;
    var elapsed=Math.round((Date.now()-S.sessionStart)/60000);
    var ts=(Math.floor(elapsed/60)>0?Math.floor(elapsed/60)+'h ':'')+elapsed%60+'m';
    [[S.players.length,'Players'],[S.matchHistory.length,'Total Matches'],[S.currentSession.length,'Session Matches'],[ts,'Play Time'],[S.numCourts,'Courts']].forEach(function(r){
      doc.setFontSize(10);doc.setTextColor(136,136,136);doc.text(r[1]+':',lm,y);doc.setTextColor(240,240,240);doc.text(String(r[0]),lm+50,y);y+=5});y+=6;
  }
  if(mode==='leaderboard'||mode==='full'){
    if(y>220){doc.addPage();doc.setFillColor(10,10,10);doc.rect(0,0,210,297,'F');y=15}
    doc.setFontSize(13);doc.setTextColor(240,240,240);doc.text('LEADERBOARD',lm,y);y+=6;
    doc.setFontSize(9);doc.setTextColor(136,136,136);doc.text('#',lm,y);doc.text('Player',lm+8,y);doc.text('W',lm+80,y);doc.text('L',lm+95,y);doc.text('Win%',lm+110,y);y+=4;
    doc.setDrawColor(42,42,42);doc.line(lm,y,lm+pw,y);y+=3;
    S.players.slice().sort(function(a,b){var ap=a.played?a.wins/a.played:0,bp=b.played?b.wins/b.played:0;return bp-ap||b.wins-a.wins}).slice(0,20).forEach(function(p,i){
      var pct=p.played?Math.round(p.wins/p.played*100):0;
      doc.setTextColor(i===0?215:136,i===0?162:136,136);doc.text(String(i+1),lm,y);
      doc.setTextColor(240,240,240);doc.text(p.name,lm+8,y);
      doc.setTextColor(0,230,118);doc.text(String(p.wins),lm+80,y);
      doc.setTextColor(232,0,28);doc.text(String(p.losses),lm+95,y);
      doc.setTextColor(240,240,240);doc.text(pct+'%',lm+110,y);y+=5;
      if(y>270){doc.addPage();doc.setFillColor(10,10,10);doc.rect(0,0,210,297,'F');y=15}
    });y+=4;
  }
  if(mode==='history'||mode==='full'){
    if(y>230){doc.addPage();doc.setFillColor(10,10,10);doc.rect(0,0,210,297,'F');y=15}
    doc.setFontSize(13);doc.setTextColor(240,240,240);doc.text('MATCH HISTORY',lm,y);y+=6;
    doc.setFontSize(8);doc.setTextColor(136,136,136);doc.text('#',lm,y);doc.text('Date',lm+12,y);doc.text('Court',lm+38,y);doc.text('Teams',lm+52,y);doc.text('Score',lm+130,y);doc.text('Winner',lm+148,y);y+=4;
    doc.setDrawColor(42,42,42);doc.line(lm,y,lm+pw,y);y+=3;
    S.matchHistory.slice().reverse().slice(0,30).forEach(function(m){
      var pA=m.teamA.map(function(id){return getP(id)?getP(id).name.split(' ')[0]:id}).join('/');
      var pB=m.teamB.map(function(id){return getP(id)?getP(id).name.split(' ')[0]:id}).join('/');
      var wN=m.winnerIds.map(function(id){return getP(id)?getP(id).name.split(' ')[0]:id}).join('/');
      doc.setTextColor(232,0,28);doc.text(pad3(m.matchNum),lm,y);
      doc.setTextColor(136,136,136);doc.text(fmtDate(m.date).slice(0,6),lm+12,y);
      doc.setTextColor(79,195,247);doc.text('C'+m.courtId,lm+38,y);
      doc.setTextColor(240,240,240);doc.text((pA+' vs '+pB).slice(0,36),lm+52,y);
      doc.setTextColor(255,234,0);doc.text(m.scoreA+'-'+m.scoreB,lm+130,y);
      doc.setTextColor(0,230,118);doc.text(wN.slice(0,18),lm+148,y);
      y+=5;if(y>270){doc.addPage();doc.setFillColor(10,10,10);doc.rect(0,0,210,297,'F');y=15}
    });
  }
  doc.setFontSize(7);doc.setTextColor(68,68,68);doc.text('Created by Jesse Quiroz · INITIAL DINK',lm,292);
  doc.save('InitialDink_Report.pdf');toast('PDF downloaded!');
}

// ── ADMIN ACTIONS ──────────────────────────────────────────────────────────────
function setSkill(skill){selectedSkill=skill;document.querySelectorAll('.skill-opt').forEach(function(b){if(b.id.indexOf('skill-')===0)b.classList.remove('active')});document.getElementById('skill-'+skill).classList.add('active')}

function addPlayer(){
  var name=document.getElementById('add-name').value.trim();
  if(!name){toast('Please enter a name');return}
  if(S.players.length>=100){toast('Max 100 players');return}
  var p={id:uid(),name:name,skill:selectedSkill,wins:0,losses:0,played:0,streak:0,bestStreak:0,status:'waiting',lastResult:'',totalPts:0,matchIds:[],waitSince:Date.now(),isFlex:false,isSub:false};
  S.players.push(p);
  S.queue.push(p.id);
  document.getElementById('add-name').value='';renderAll();toast(name+' added!');
}


function removePlayer(id){
  var p=getP(id);var name=p?p.name:'Player';
  if(!confirm(name+' will be removed from the active roster, but their match history, scores, and stats will be kept permanently in History and PDF reports.\n\nContinue?'))return;
  if(!p)return;
  // ── SOFT ARCHIVE — preserve match history forever ──────────────────────
  // We do NOT delete the player record. Deleting it would orphan every
  // match in S.matchHistory that references their ID (teamA/teamB/
  // winnerIds/loserIds), making their name disappear from History, PDF
  // reports, and past results — even though those games genuinely happened.
  // Instead we mark them archived: they vanish from the active roster,
  // queue, and matchmaking pool, but getP() still finds them everywhere
  // their ID is referenced, so every past match still shows their real
  // name, their team, and their score exactly as it happened.
  p.isArchived = true;
  p.archivedAt = Date.now();
  p.status = 'archived';
  // Remove from queue, flex pool, and challenge list — they're done for the day
  var qi=S.queue.indexOf(id);if(qi>-1)S.queue.splice(qi,1);
  var fi=S.flexPool.indexOf(id);if(fi>-1)S.flexPool.splice(fi,1);
  var ci=S.challengeList.indexOf(id);if(ci>-1)S.challengeList.splice(ci,1);
  // Remove from active courts — free the court, return other 3 to front of queue
  S.courts.forEach(function(c,idx){
    if(!c.match)return;
    var allIds=c.match.teamA.concat(c.match.teamB);
    if(allIds.indexOf(id)===-1)return;
    var others=allIds.filter(function(pid){return pid!==id});
    others.forEach(function(pid){var pp=getP(pid);if(pp)pp.status='waiting';S.queue.unshift(pid)});
    c.match=null;c.startTime=null;
    if(S.timers[idx]){clearInterval(S.timers[idx]);delete S.timers[idx]}
  });
  validateQueue();
  renderAll();toast(name+' removed from roster — their match history is kept');
}

function resetSession(){
  if(!confirm('This will END all live matches, clear the entire queue, and wipe all stats and match history.\n\nPlayer names will be kept, but everything else resets to zero. This cannot be undone.\n\nAre you sure?'))return;
  if(S.currentSession.length>0)S.sessionHistory.push({date:S.sessionStart,matchCount:S.currentSession.length,playerCount:S.players.length});
  S.players.forEach(function(p){p.wins=0;p.losses=0;p.played=0;p.streak=0;p.bestStreak=0;p.status='waiting';p.lastResult='';p.totalPts=0;p.matchIds=[];p.waitSince=Date.now();p.lastCourt=null});
  S.courts.forEach(function(c){c.match=null;c.startTime=null;c.heldOpen=false});
  S.queue=S.players.filter(function(p){return !p.isFlex&&!p.isSub}).map(function(p){return p.id});
  S.flexPool=S.players.filter(function(p){return p.isFlex||p.isSub}).map(function(p){return p.id});
  S.matchHistory=[];S.currentSession=[];S.partnerHistory={};S.opponentHistory={};S.totalMatches=0;S.courtUsage={};S.sessionStart=Date.now();
  S.isolationGroups=[];S.roundCounter=0;S.partnerLastRound={};
  Object.values(S.timers).forEach(function(t){clearInterval(t)});S.timers={};
  renderAll();toast('Session reset!');
}

function endSession(){
  if(!confirm('End and archive this session?'))return;
  if(S.currentSession.length>0)S.sessionHistory.push({date:S.sessionStart,matchCount:S.currentSession.length,playerCount:S.players.length});
  S.currentSession=[];S.sessionStart=Date.now();
  showPage('session');renderAll();toast('Session archived!');
}

function endSessionFull(){
  if(!confirm('End session and remove ALL players? This cannot be undone.'))return;
  // Archive current session before wiping
  if(S.currentSession.length>0||S.players.length>0){
    S.sessionHistory.push({date:S.sessionStart,matchCount:S.currentSession.length,playerCount:S.players.length});
  }
  // Stop all timers
  Object.values(S.timers).forEach(function(t){clearInterval(t)});S.timers={};
  // Full wipe
  S.players=[];
  S.courts=Array.from({length:S.numCourts},function(_,i){return{id:i+1,match:null,startTime:null,heldOpen:false}});
  S.queue=[];
  S.flexPool=[];
  S.challengeList=[];
  S.guestPlayers={};
  S.isolationGroups=[];S.roundCounter=0;S.partnerLastRound={};
  S.matchHistory=[];S.currentSession=[];
  S.partnerHistory={};S.opponentHistory={};
  S.totalMatches=0;S.courtUsage={};S.liveScores={};
  S.sessionStart=Date.now();
  renderAll();
  toast('Session ended — all players removed. Ready for next session!');
  showPage('admin');
}

// ── LOCALSTORAGE ───────────────────────────────────────────────────────────────
var STORAGE_KEY='initialdink_v9';
function saveState(){
  try{localStorage.setItem(STORAGE_KEY,JSON.stringify({players:S.players,numCourts:S.numCourts,liveScores:S.liveScores,queue:S.queue,matchHistory:S.matchHistory,sessionHistory:S.sessionHistory,currentSession:S.currentSession,sessionStart:S.sessionStart,partnerHistory:S.partnerHistory,opponentHistory:S.opponentHistory,totalMatches:S.totalMatches,courtUsage:S.courtUsage,isolationGroups:S.isolationGroups,flexPool:S.flexPool,isolationRounds:S.isolationRounds,roundCounter:S.roundCounter,strictNoRepeatTeammates:S.strictNoRepeatTeammates,partnerLastRound:S.partnerLastRound,challengeList:S.challengeList,guestPlayers:S.guestPlayers,courts:S.courts.map(function(c){return{id:c.id,match:c.match,startTime:c.startTime,heldOpen:c.heldOpen||false}})}))}catch(e){}
}
function loadState(){
  try{
    var raw=localStorage.getItem(STORAGE_KEY);if(!raw)return false;
    var d=JSON.parse(raw);
    S.players=d.players||[];S.numCourts=d.numCourts||2;S.queue=d.queue||[];
    S.matchHistory=d.matchHistory||[];S.sessionHistory=d.sessionHistory||[];
    S.currentSession=d.currentSession||[];S.sessionStart=d.sessionStart||Date.now();
    S.partnerHistory=d.partnerHistory||{};S.opponentHistory=d.opponentHistory||{};
    S.totalMatches=d.totalMatches||0;S.courtUsage=d.courtUsage||{};S.liveScores=d.liveScores||{};
    S.isolationGroups=d.isolationGroups||[];S.flexPool=d.flexPool||[];
    S.isolationRounds=d.isolationRounds||2;S.roundCounter=d.roundCounter||0;
    S.strictNoRepeatTeammates=true; // always enforced — feature is permanently on
    S.partnerLastRound=d.partnerLastRound||{};
    S.challengeList=d.challengeList||[];
    S.guestPlayers=d.guestPlayers||{};
    S.courts=(d.courts||[]).map(function(c){return{id:c.id,match:c.match||null,startTime:c.startTime||null,heldOpen:c.heldOpen||false}});
    if(S.courts.length!==S.numCourts){var ex=S.courts.slice();S.courts=Array.from({length:S.numCourts},function(_,i){return ex[i]||{id:i+1,match:null,startTime:null}})}
    S.courts.forEach(function(c,i){if(c.match)startTimer(i)});
    return true;
  }catch(e){return false}
}

// ── NAV ────────────────────────────────────────────────────────────────────────
function showPage(id){
  document.querySelectorAll('.page').forEach(function(p){p.classList.remove('active')});
  document.querySelectorAll('.nav-btn').forEach(function(b){b.classList.remove('active')});
  document.getElementById('page-'+id).classList.add('active');
  var nb=document.getElementById('nav-'+id);if(nb)nb.classList.add('active');
  if(id==='players'){document.getElementById('player-profile-view').style.display='';document.getElementById('profile-detail').style.display='none'}
  renderAll();
}

['courts','queue','history','players','leaderboard','analytics','session','admin'].forEach(function(id){document.getElementById('nav-'+id).addEventListener('click',function(){showPage(id)})});
document.getElementById('nav-tv').addEventListener('click',function(){document.body.classList.add('tv-mode');showPage('tv');renderTV()});
document.getElementById('btn-exit-tv').addEventListener('click',function(){document.body.classList.remove('tv-mode');showPage('courts')});
document.getElementById('btn-assign-all').addEventListener('click',function(){assignAll()});
document.getElementById('btn-assign-all-2').addEventListener('click',function(){assignAll()});
document.getElementById('btn-challenge').addEventListener('click',openChallengeModal);
document.getElementById('btn-challenge-start').addEventListener('click',startChallengeMatch);
document.getElementById('btn-challenge-cancel').addEventListener('click',function(){document.getElementById('challenge-modal-overlay').classList.add('hidden')});
document.getElementById('btn-add-player').addEventListener('click',addPlayer);
document.getElementById('btn-reset').addEventListener('click',resetSession);
document.getElementById('btn-end-session').addEventListener('click',endSession);
document.getElementById('btn-end-session-admin').addEventListener('click',endSessionFull);
document.getElementById('btn-session-pdf').addEventListener('click',function(){exportPDF('full')});
document.getElementById('btn-export-csv').addEventListener('click',exportCSV);
document.getElementById('btn-export-pdf').addEventListener('click',function(){exportPDF('history')});
document.getElementById('btn-export-lb').addEventListener('click',function(){exportPDF('leaderboard')});
document.getElementById('btn-back-players').addEventListener('click',function(){document.getElementById('player-profile-view').style.display='';document.getElementById('profile-detail').style.display='none'});
document.getElementById('add-name').addEventListener('keydown',function(e){if(e.key==='Enter')addPlayer()});
document.getElementById('skill-beginner').addEventListener('click',function(){setSkill('beginner')});
document.getElementById('skill-intermediate').addEventListener('click',function(){setSkill('intermediate')});

document.getElementById('sm-win-a').addEventListener('click',function(){recordWin('A')});
document.getElementById('sm-win-b').addEventListener('click',function(){recordWin('B')});
document.getElementById('sm-cancel').addEventListener('click',function(){document.getElementById('score-modal').classList.add('hidden')});
document.getElementById('eg-confirm').addEventListener('click',confirmEndGame);
document.getElementById('eg-manual-pick').addEventListener('click',function(){
  var box=document.getElementById('eg-manual-picker-box');
  if(this.checked){
    box.style.display='';
    document.getElementById('eg-no-refill').checked=false;
    egManualSelected=[];
    renderEgManualPlayerList(pendingEndGame.courtIdx);
  }else{
    box.style.display='none';
  }
});
document.getElementById('eg-no-refill').addEventListener('click',function(){
  if(this.checked){
    document.getElementById('eg-manual-pick').checked=false;
    document.getElementById('eg-manual-picker-box').style.display='none';
  }
});
document.getElementById('eg-score-instead').addEventListener('click',function(){
  document.getElementById('endgame-modal').classList.add('hidden');
  // Show score modal for manual entry
  var idx=pendingEndGame.courtIdx;
  var court=S.courts[idx];if(!court||!court.match)return;
  pendingWin.courtIdx=idx;
  var pA1=getP(court.match.teamA[0]),pA2=getP(court.match.teamA[1]);
  var pB1=getP(court.match.teamB[0]),pB2=getP(court.match.teamB[1]);
  var ls=S.liveScores[court.id]||{a:0,b:0};
  document.getElementById('score-modal-title').textContent='Court '+court.id+' — Confirm Score';
  document.getElementById('sm-team-a-lbl').textContent=(pA1?pA1.name:'?')+' & '+(pA2?pA2.name:'?');
  document.getElementById('sm-team-b-lbl').textContent=(pB1?pB1.name:'?')+' & '+(pB2?pB2.name:'?');
  document.getElementById('sm-score-a').value=ls.a;
  document.getElementById('sm-score-b').value=ls.b;
  document.getElementById('score-modal').classList.remove('hidden');
});
document.getElementById('eg-cancel').addEventListener('click',function(){document.getElementById('endgame-modal').classList.add('hidden')});
document.getElementById('replace-cancel').addEventListener('click',function(){document.getElementById('replace-modal').classList.add('hidden')});
document.getElementById('replace-remove-entirely').addEventListener('click',removeLeavingPlayerEntirely);
document.getElementById('btn-random-4').addEventListener('click',pickRandom4);
document.getElementById('btn-challenge-list-add').addEventListener('click',addToChallengeList);

// Type-ahead input behavior: live search, keyboard navigation, click-away to close
var _challengeInput=document.getElementById('challenge-list-add-input');
_challengeInput.addEventListener('input',function(){
  renderChallengeSuggestions();
});
_challengeInput.addEventListener('focus',function(){
  renderChallengeSuggestions();
});
_challengeInput.addEventListener('keydown',function(e){
  var box=document.getElementById('challenge-list-suggestions');
  var items=box.querySelectorAll('.challenge-suggest-item');
  if(e.key==='ArrowDown'){
    e.preventDefault();
    if(!items.length)return;
    challengeHighlightIdx=Math.min(challengeHighlightIdx+1,items.length-1);
    items.forEach(function(it,i){it.classList.toggle('highlighted',i===challengeHighlightIdx)});
    items[challengeHighlightIdx].scrollIntoView({block:'nearest'});
  } else if(e.key==='ArrowUp'){
    e.preventDefault();
    if(!items.length)return;
    challengeHighlightIdx=Math.max(challengeHighlightIdx-1,0);
    items.forEach(function(it,i){it.classList.toggle('highlighted',i===challengeHighlightIdx)});
    items[challengeHighlightIdx].scrollIntoView({block:'nearest'});
  } else if(e.key==='Enter'){
    e.preventDefault();
    if(challengeHighlightIdx>-1 && items[challengeHighlightIdx]){
      selectChallengeSuggestion(items[challengeHighlightIdx].getAttribute('data-pid'));
    } else {
      addToChallengeList();
    }
  } else if(e.key==='Escape'){
    hideChallengeSuggestions();
  }
});
document.addEventListener('click',function(e){
  if(e.target.id!=='challenge-list-add-input' && !e.target.closest('#challenge-list-suggestions')){
    hideChallengeSuggestions();
  }
});

function toast(msg){var t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');setTimeout(function(){t.classList.remove('show')},2500)}

document.getElementById('theme-toggle-btn').addEventListener('click', toggleTheme);

// ── INIT ───────────────────────────────────────────────────────────────────────
loadTheme();
if(loadState()){
  renderCourtPicker();renderAll();toast('Session restored!');
}else{
  setCourts(2);renderCourtPicker();renderAll();
}