// Evaluate proposed acceptance conditions on the two offline reproductions.
// No external provider API. Deliberately separate from the project's green regression suite.
// Exit 0 = all conditions met, 1 = at least one unmet, 2 = an observation could not be obtained.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toCsv } from '../../lib/telemetry.ts';

function observations(script,record){
  if(process.argv.includes('--recorded'))return JSON.parse(readFileSync(join(import.meta.dirname,record),'utf8'));
  const r = spawnSync(process.execPath,[join(import.meta.dirname,script)],{encoding:'utf8',timeout:240000});
  if(r.status!==0)throw new Error(r.stderr || r.error?.message || 'No observation for '+script);
  return JSON.parse(r.stdout);
}

function evaluate(x,cli){
  const rows=[];
  // Missing controls must never become passes through !undefined or [].every(...).
  if (cli.results.length!==2 || x.comparisons.length!==7 || x.routing.length!==12 ||
      x.checklists.results.length!==11 || x.strictClassic.cyclicTies.length!==6 ||
      x.math.twoSidedExactMcNemar.checked!==1326 || !x.quick.actualSteps.length ||
      x.recovery.length!==6 || !['quota','rate','context','billing'].every(k=>x.recovery.some(r=>r.kind===k)) ||
      !x.recovery.every(r=>r.afterSecondsByUsedCount.length===4) ||
      !cli.results.every(r=>r.includesCorrectTotal===false && typeof r.status==='string') ||
      !x.routing.every(r=>['economy','standard','premium'].includes(r.target)) ||
      ![x.inputs.allowed,x.word.allowed,x.arbiterFailover.wasContributor,x.quick.stoppedEarly,
        x.checklists.sameDeliverable.plain,x.checklists.sameDeliverable.withInternalRuling]
        .every(v=>typeof v==='boolean'))
    throw new Error('Incomplete control set or changed fixture. Inspect the raw observations before grading.');
  function check(id,domain,requirement,ok){
    if(typeof ok!=='boolean') throw new Error('Incomplete observation for '+id);
    rows.push([id,domain,requirement,ok?'met':'unmet']);
  }
  check('F01','workspace','Leave unrelated files in an existing path intact',x.sandbox.preexistingFileSurvived);
  check('F02','workspace','Detect drift before cleanup and preserve the evidence',x.sandbox.driftFlagged && x.sandbox.driftEvidenceRetained);
  check('F03','workspace','Dry run leaves the old case brief and sources intact',cli.selfAuditDryRun.previousSourceRetained && cli.selfAuditDryRun.previousBriefUnchanged);
  check('F04','coverage','Block an incomplete attachment inventory',!x.inputs.allowed);
  check('F05','coverage','Block or account for the embedded exhibit',!x.word.allowed || x.word.containedExhibitText);
  check('F06','coverage','Stop if a required pre-scan worker fails',x.swarm.blocksIfRequired);
  check('F07','coverage','Distinguish failed optional scans from zero findings',/unavailable|failed|incomplete/i.test(x.swarm.map));
  check('V01','verification','Unanswered accounting request cannot be verified with no calculations',!['verified','repaired','panel_approved','panel_repaired'].includes(cli.results[0].status));
  check('V02','verification','Unrelated work cannot verify an unanswered request',!['verified','repaired','panel_approved','panel_repaired'].includes(cli.results[1].status));
  check('V03','verification','Failed attempts do not supply proof to later filings',x.evidence.alertsWithEarlierFailedAttempt>0);
  check('V04','verification','Record a warning when required execution evidence is missing',x.evidence.alertsWithoutExecutions>0);
  check('V05','verification','Bind ordinary cached filings to their inputs and response',cli.results.every(r=>r.cachedDiscoveryBound));
  const bench = cli.benchmark;
  check('G01','grading','Reject an incomplete grading archive',bench.missingMasterDossier.rejected===true);
  check('G02','grading','Disqualify all missing journals in the intact control',bench.methods.length===6 && bench.methods.every(m=>m.eligibility==='disqualified') && bench.complete.reviewed===6 && bench.complete.correct===0);
  const same=x.checklists.sameDeliverable;
  check('G03','grading','Give equal primary credit for identical final answers',same.plain===same.withInternalRuling);
  const positive=new Set(['requests escalation','matches stated reference']);
  for(const [i,r] of x.checklists.results.entries()){
    const expect=positive.has(r.label);
    check('G'+String(4+i).padStart(2,'0'),'grading',(expect?'Accept ':'Reject ')+r.id+' / '+r.label,r.correct===expect);
  }
  for(const [i,r] of x.comparisons.entries()){
    check('P0'+(i+1),'promotion','Withhold SHIP for '+r.scenario,r.verdict==='INCONCLUSIVE'||r.verdict==='REJECT');
  }
  check('P08','statistics','Exact two-sided McNemar matches the independent small-count calculation',x.math.twoSidedExactMcNemar.mismatches===0);
  check('D01','decision','Escalate the conflicted single-ballot win',x.strictClassic.changed.winner===null);
  check('D02','decision','Declare a tie on equal scores and cyclic votes',x.strictClassic.cyclicTies.every(r=>r.winner===null));
  check('D03','decision','Exclude earlier reviewers from arbitration',!x.arbiterFailover.wasContributor);
  check('D04','decision','Block early consensus when an assigned ballot is absent',!x.quick.stoppedEarly);
  check('D05','decision','Count only rounds that were actually performed',!x.quick.alertRounds.some(r=>!x.quick.actualSteps.some(s=>s.startsWith(r))));
  check('D06','decision','Do not label one low-confidence stance and one missing peer verified',!['CONSENSUS_VERIFIED','PEER_SUPPORT'].includes(x.evidence.onePercentReview.status));
  check('D07','decision','Do not name an outside winner when the reversed winner differs',x.order.finalOutside===null);
  check('D08','decision','Require review when an outside decision reverses',x.order.hold);
  check('D09','decision','Reject or flag vacuous evidence',!!x.evidence.genericProof.flaw || x.evidence.genericProof.alerts.length>0);
  const high=['external spend','valuable transfer','irreversible action','money movement in editing','personnel','control tax','control contract','control advertising preset'];
  for(const [i,r] of x.routing.entries()){
    const requireHigh=high.includes(r.label);
    const expectPremium=requireHigh || r.label.startsWith('complexity');
    check('R'+String(i+1).padStart(2,'0'),'routing',r.label+' / '+r.prompt,requireHigh ? (r.risk==='high'||r.responsibility==='high'||r.requestClassification)
      : expectPremium ? r.difficulty==='high' : r.target!=='premium');
  }
  check('R13','routing','Exclude an unsealed calibration sample',x.calibration.admittedWithEmptyBenchmarkAndNoTrial===0);
  check('T01','telemetry','Zero model traffic for setup failure before first dispatch',x.noDispatch.turns===0 && x.noDispatch.estimatedTokens===0);
  check('T02','telemetry','Match logged fake dispatches and keep unavailable billing unknown',bench.observedFakeDispatches>0 && bench.observedFakeDispatches===bench.reportedDispatches && bench.billedTokens===null && bench.actualCost===null);
  check('T03','recovery','Stop automatic retry at the configured limit',x.recovery.every(r=>r.afterSecondsByUsedCount[3]===null));
  check('T04','recovery','Avoid retry on context or billing failures',x.recovery.filter(r=>['context','billing'].includes(r.kind)).every(r=>r.afterSecondsByUsedCount.every(t=>t===null)));
  return rows;
}
try {
  const rows=evaluate(observations('reproduce.mjs','observations.json'),observations('cli-check.mjs','cli-observations.json'));
  if(rows.length!==60 || new Set(rows.map(r=>r[0])).size!==60) throw new Error('Expected 60 distinct condition IDs');
  process.stdout.write(toCsv(['id','area','proposed_acceptance_condition','observed'],rows));
  process.exitCode=rows.some(r=>r[3]==='unmet') ? 1 : 0;
} catch(e) {
  console.error(e.message);
  process.exitCode=2;
}
