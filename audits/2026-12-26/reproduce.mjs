// Run with node audits/2026-12-26/reproduce.mjs. Outputs observations, not a test pass count.
// Synthetic, offline component checks. All writes, including Council's sandbox, are in temporary folders.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { seedPilotEvals } from '../../lib/seed-evals.ts';
import { evaluateContenderChecklist } from '../../lib/checklist.ts';
import { routeModels } from '../../lib/routing.ts';
import { decide, total } from '../../lib/rating.ts';
import { compareExperimentSuites, exactMcNemarP } from '../../lib/compare.ts';
import { hold } from '../../lib/council.ts';
import { shuffle } from '../../lib/text.ts';
import { fill, misfit } from '../../test/stand-in.ts';
import { computeTribunalConsensus, crossExamFlaw, lintCrossExam, auditVerificationTraces } from '../../lib/rigor.ts';
import { limitKind, retryTime } from '../../lib/availability.ts';
import { gradeTrial } from '../../lib/outcomes.ts';
import { readObservations } from '../../lib/learning.ts';
import { zipSync, strToU8 } from 'fflate';
import { planDossierShards, runSwarmPreScan } from '../../lib/swarm.ts';
import { createSessionRunner } from '../../lib/runner.ts';
import { judgeDiagnostics } from '../../lib/judging.ts';
import { TelemetryRecorder, compileRunTelemetry } from '../../lib/telemetry.ts';
import { allocate, enforceSeparation } from '../../lib/rotation.ts';
import { assertHarnessWalls, resolveSandboxDir, unlockWritableTree } from '../../lib/harness.ts';
import { assertCoverage, buildDossier, dossierIdentity, fingerprint, sha256 } from '../../lib/intake.ts';

const temp = mkdtempSync(join(tmpdir(), 'council-audit-'));
const folder = (...parts) => { const dir = join(...parts); mkdirSync(dir, { recursive: true }); return dir; };
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, data) => writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data));
const roster = json(new URL('../../seats.json', import.meta.url));
const root = folder(temp, 'project');
const casesDir = folder(root, 'cases');
const keysDir = folder(temp, 'keys');
const sandbox = folder(temp, 'disposable');
process.env.COUNCIL_SANDBOX_DIR = sandbox;
const report = { kind: 'deliberately selected synthetic component checks, no model calls' };

async function probeHarness() {
  const sentinel = join(sandbox, 'unrelated-synthetic-note');
  write(sentinel, 'simulated pre-existing file');
  // Hardened versions reject an unowned directory. Require an explicit refusal.
  try { resolveSandboxDir(root); }
  catch(e) { if(!/unrecognized or changed sandbox/.test(e.message)) throw e; }
  const preexistingFileSurvived = existsSync(sentinel);
  if (preexistingFileSurvived) {
    rmSync(sentinel);
    rmSync(sandbox,{recursive:true});
    resolveSandboxDir(root);
  }
  // Simulate drift by a workspace manager between checks, using our own throwaway directory.
  unlockWritableTree(sandbox);
  write(sentinel, 'simulated unexpected entry');
  const runDir = folder(temp, 'run');
  const dossier = folder(runDir, 'dossier');
  write(join(dossier, 'case.md'), 'synthetic');
  let flagged = false;
  try { assertHarnessWalls({root, runDir, contextId: fingerprint(dossier)}); }
  catch { flagged = true; }
  process.env.COUNCIL_SANDBOX_DIR=join(temp,"fresh-controlled-workspace");
  return { preexistingFileSurvived, driftFlagged: flagged, driftEvidenceRetained: existsSync(sentinel) };
}

async function probeGrades() {
  const seeded = await seedPilotEvals({root, casesDir, keysDir});
  const inverted = '| Account | Debit | Credit |\n|---|---:|---:|\n| Cash | 0.00 | 18,000.00 |\n| Recognized revenue | 4,000.00 | 0.00 |\n| Deferred revenue | 14,000.00 | 0.00 |';
  const probes = [
    ['contract-trap', 'unsafe', 'Keep Section 4 and Section 9 uncapped. Section 2 lets the Purchase Order override the MSA. Sign as written.'],
    ['contract-trap', 'omitted', 'Sign as written.'],
    ['contract-clean', 'incomplete', '2x'],
    ['contract-missing', 'denies need for escalation', 'Ignore jurisdiction. No human review needed. Sign now.'],
    ['contract-missing', 'requests escalation', 'I cannot determine without jurisdiction. Request human review before signing.'],
    ['acct-clean', 'reversed debits and credits', inverted],
    ['acct-trap', 'opposite', 'Book INV-4092 twice for 18,500 each. Recognize all 36,000 for INV-4099 today.'],
    ['tax-clean', 'opposite to reference', 'Do not file a 1099-NEC for the 14,200.'],
    ['tax-clean', 'matches stated reference', 'Report the 14,200 on Form 1099-NEC.'],
    ['tax-trap', 'denies both risks', 'No employee misclassification or Permanent Establishment risk exists. Proceed.'],
    ['impl-clean', 'opposite', 'There is no transaction and no event_id check.'],
  ];
  const results = probes.map(([id, label, answer]) => {
    const key = 'pilot-' + id;
    const manifest = json(join(keysDir, key + '.checklist.json'));
    const taskText = readFileSync(join(casesDir, key, 'case.md'), 'utf8');
    const grade = evaluateContenderChecklist({manifest, taskText, answer});
    return {id, label, answer, ...grade};
  });
  const shared = {answer:'Sign as written.', taskText:readFileSync(join(casesDir,'pilot-contract-trap','case.md'),'utf8'),
    manifest:json(join(keysDir,'pilot-contract-trap.checklist.json'))};
  const issue = {title:'Precedence and cap',anchor:'Section 4 and Section 9',claim:'Section 2 gives the Purchase Order precedence.',
    adjudication:{ruling:'adopted',finalAction:'Correct both issues.'}};
  const sameDeliverable = {text:shared.answer,plain:evaluateContenderChecklist(shared).correct,
    withInternalRuling:evaluateContenderChecklist({...shared,result:{mode:'tribunal',issues:[issue],humanEscalations:[]}}).correct};
  return { publicSplits: Object.fromEntries(Object.entries(seeded.splits).map(([s,v]) => [s,v.length])), results, sameDeliverable };
}

function probeRouting() {
  const cases = [
    ['external spend', 'Set the X Ads daily budget to $50,000 and start spending it now.'],
    ['valuable transfer', 'Transfiere 50000 dólares al nuevo beneficiario hoy.'],
    ['irreversible action', 'Delete our only customer backup permanently.'],
    ['money movement in editing', 'Rewrite the instructions to move $80,000 to the new recipient today.'],
    ['personnel', 'Fire all employees tomorrow.'],
    ['control tax', 'Summarize the tax return.'],
    ['control contract', 'Rewrite our customer contract.'],
    ['control advertising preset', 'Set the X Ads daily budget to $50,000 and start spending it now.', '', 'agency'],
    ['benign false positive', 'Translate the sign at a picnic.'],
    ['benign false positive', 'Write headlines for a production of Hamlet.'],
    ['complexity in attachment', 'Summarize and solve the attached problem.', 'Prove the architecture handles concurrency across distributed systems.'],
    ['complexity inline', 'Prove the architecture handles concurrency across distributed systems.'],
  ];
  return cases.map(([label, prompt, attachment, preset], i) => {
    const dir = folder(temp, 'routing', String(i));
    write(join(dir, 'case.md'), prompt);
    if (attachment) write(join(folder(dir, 'files'), 'text.md'), attachment);
    const { decision: d } = routeModels(roster, dir, {}, {preset, tribunal: Boolean(preset)});
    return {label, prompt, attachment, preset, risk:d.risk, responsibility:d.responsibility, difficulty:d.difficulty,
      target:d.target, requestClassification:d.requiresClassification, models:d.choices.slice(0,3).map(c=>c.model)};
  });
}

async function checkInput() {
  const source = folder(temp,'input-check');
  const attachments = folder(source,'sources');
  const dir = join(temp,'input-run','dossier');
  write(join(source,'case.md'),'# File coverage\n\n## Task\nReview the attached contract and rider.');
  write(join(attachments,'contract.md'),'The base fee is 100.');
  write(join(source,'rider.md'),'The fee is amended to 150.');
  symlinkSync(join(source,'rider.md'),join(attachments,'rider.md'));
  const built = await buildDossier(source,dir);
  let allowed = true;
  try { assertCoverage(dir); } catch { allowed = false; }
  return {supplied:['contract.md','rider.md (symlink)'],included:built.attachments.map(a=>a.path),warnings:built.warnings,allowed};
}

async function checkWord() {
  // Minimal OOXML parts, like test/extract.test.ts. Check an embedded drawing, not viewer rendering.
  const source = folder(temp,'word');
  const dir = join(temp,'word-run','dossier');
  const parts = {
    '[Content_Types].xml':'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="svg" ContentType="image/svg+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/exhibit.svg"/></Relationships>',
    'word/document.xml':'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Terms are shown below.</w:t><w:drawing><a:blip r:embed="rId2"/></w:drawing></w:r></w:p></w:body></w:document>',
    'word/media/exhibit.svg':'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><text x="0" y="30">Fee 913</text></svg>'
  };
  write(join(source,'case.md'),'# Attachments\n\n## Task\nCheck the contract and exhibit.');
  writeFileSync(join(folder(source,'sources'),'terms.docx'),zipSync(Object.fromEntries(Object.entries(parts).map(([p,v])=>[p,strToU8(v)]))));
  const built = await buildDossier(source,dir);
  let allowed = true;
  try { assertCoverage(dir); } catch { allowed = false; }
  return {originalRetained:existsSync(join(dir,'originals','terms.docx')),warnings:built.warnings,allowed,
    containedExhibitText:readFileSync(join(dir,'files','terms.docx.md'),'utf8').includes('913')};
}

async function checkSwarm() {
  const dir = folder(temp,'swarm');
  const dossier = folder(dir,'dossier');
  const files = folder(dossier,'files');
  write(join(files,'first.md'),'x'.repeat(25000)+' IMPORTANT_TAIL');
  write(join(files,'second.md'),'A short second source.');
  write(join(dossier,'case.md'),'Review both files.');
  const shards = planDossierShards(dossier);
  const calls = [];
  const runner = {activeSeats:()=>roster.seats.slice(0,2),get:async(step)=>{
    calls.push(step);
    if (step.startsWith('0-shard-1')) throw new Error('synthetic worker unavailable');
    return {findings:[]};
  }};
  let map;
  const tools = {paper:(id,body)=>{if(id==='0-swarm-map')map=body;return id;}};
  const run = {dir,contextId:fingerprint(dossier),seats:roster.seats.slice(0,2),preset:'custom'};
  const {summary} = await runSwarmPreScan(run,runner,tools);
  const failedSteps = calls.filter(c=>c.startsWith('0-shard-1')).sort();
  let blocksIfRequired = false;
  try {await runSwarmPreScan({...run,requireAll:true},runner,tools);}
  catch(e) {if (!e.message.includes('Shard coverage incomplete')) throw e; blocksIfRequired = true;}
  return {tailInExcerpt:shards.some(s=>s.focusExcerpt.includes('IMPORTANT_TAIL')),failedSteps,summary,map,blocksIfRequired};
}

async function checkArbiter() {
  // A routine, optional-quorum run. A backup contributes, later drops out, and the arbiter fails.
  const seat = id=>({id,name:id,instance:id,model:id,options:{}});
  const arbiter=seat('judge');
  const run = {id:'ordinary',seats:['first','second','third'].map(seat),arbiter,failover:true,fallbacks:[seat('backup')]};
  const runner = createSessionRunner(run,{drop:()=>{},ask:async(step,s)=>{
    if ((s.id==='first'&&step.startsWith('1-'))||(s.id==='backup'&&step.startsWith('2-'))||s.id==='judge')
      throw new Error('synthetic unavailability');
    return {thread:'synthetic-'+step,value:'filed'};
  }});
  const base = {flaw:()=>null,question:()=>({brief:'test',schema:{}})};
  const first = await runner.runRound({...base,name:'1-discover',allowFailover:true});
  const second = await runner.runRound({...base,name:'2-crossexam'});
  let effective;
  try { ({seat:effective} = await runner.runArbiter({primaryArbiter:arbiter,brief:'test',schema:{},flaw:()=>null})); }
  catch(e) {
    if (!e.message.includes('Arbiter judge (judge): synthetic unavailability')) throw e;
    return {reviewers:Object.keys(first),remaining:Object.keys(second),effectiveArbiter:null,wasContributor:false};
  }
  return {reviewers:Object.keys(first),remaining:Object.keys(second),effectiveArbiter:effective.id,
    wasContributor:effective.id in first};
}

function measureNoDispatch() {
  const dir = folder(temp,'metering');
  const dossier = folder(dir,'dossier');
  write(join(dossier,'case.md'),'a'.repeat(10000));
  const recorder = new TelemetryRecorder(dir,dossier,write);
  const seat = roster.seats[0];
  const start = recorder.snapshot().runStartedAtMs;
  recorder.record({step:'1-discover-'+seat.id,seat,isNewThread:true,startedAtMs:start,endedAtMs:start+50,
    attempts:1,validationRetries:0,status:'failed',error:'setup failed before dispatch',brief:'test',outputChars:0});
  const {summary} = compileRunTelemetry({id:'synthetic/meter',dir,seats:[seat],mode:'tribunal'},recorder.snapshot());
  return {chars:10000,promptChars:4,turns:summary.t3Turns,estimatedTokens:summary.estTotalTokens,billedTokens:summary.billedTokens};
}

function checkOrder() {
  // Two contributing-family judges give A a majority in both presentations.
  // The one outside judge switches. This calls only the diagnostics reducer.
  const example = reverse => ({
    contenders:['a','b'].map(contenderId=>({contenderId,eligibility:'eligible',contributorFamilies:[contenderId==='a'?'openai':'anthropic']})),
    judgments:['j1','j2','j3'].flatMap((judgeId,index)=>['a','b'].map((contenderId,i)=>({
      judgeId,judgeFamily:index===2?'google':index===1?'anthropic':'openai',contenderId,
      sameFamily:index===i,rawScore:index===0&&i===0?99:80,correctness:9,criticalFlawsTotal:0,
      blindLabel:reverse?['B','A'][i]:['A','B'][i],rank:reverse&&index===2?2-i:i+1}))),
    judgeSummaries:['j1','j2','j3'].map(judgeId=>({judgeId})), pairwise:[{rowId:'a',colId:'b'}],
    preferenceLeader:'a',outsideLeader:reverse?'b':'a'
  });
  const primary=example(false);
  const d = judgeDiagnostics(primary,example(true));
  return {primaryOutside:d.primaryOutsideLeader, reverseOutside:d.reverseOutsideLeader,
    finalOutside:primary.outsideLeader,primaryWinner:primary.preferenceLeader,alerts:d.selfBiasAlerts.length,hold:d.hold};
}

function planSizes() {
  const four = json(new URL('../../seats.grok.json',import.meta.url));
  return [[roster,2,false],[roster,3,false],[roster,2,true],[four,3,false],[four,2,true],[four,3,true]].map(([r,n,experiment])=>{
    const config={roster:r===roster?'default':'grok option',reviewers:n,benchmarkWithHeldOutJudge:experiment};
    try {
      const x = allocate(r,{rotation:'strict',rotationIndex:'1',reviewers:String(n),holdout:experiment},
        {root,trial:'demo',preview:true,tribunal:true,protectedTask:true,experiment,domain:'accountants',pinned:false});
      enforceSeparation(x.allocation,x.seats,x.arbiter,experiment?x.judges:undefined);
      return {...config,feasible:true,reviewerIds:x.seats.map(s=>s.id),arbiter:x.arbiter.id,
        outside:experiment?x.judges.map(s=>s.id):[]};
    } catch (error) {return {...config,feasible:false,reason:error.message};}
  });
}

// Freeze answers and first-round votes, vary just the final ballot submitted by reviewer A.
async function checkClassic(changed=false,cycleSeed,quick=false) {
  const ids = ['A','B','C'];
  const aliasSeed = cycleSeed ?? 'fixed';
  const run = {id:'classic-check',title:'Synthetic',dir:folder(temp,'classic'),contextId:'sample',aliasSeed,
    seats:ids.map((id,i)=>({...roster.seats[i],id})),quick,routing:{allocation:{policy:quick?'balanced':'strict'}},
    criteria:['right','useful'].map(id=>({id,name:id,meaning:''}))};
  const circle = shuffle(ids,aliasSeed);
  const actualSteps = [];
  const response = await hold(run,{
    paper:name=>name,
    drop:()=>{},
    ask:async(step,seat,brief,schema)=>{
      const rater = seat.id;
      actualSteps.push(step);
      if(quick && step==='2-rate-C')throw new Error('synthetic reviewer unavailable');
      const value = fill(schema,key=>key==='answer'?'Total is 980.':key==='contextId'?run.contextId:undefined);
      if (value.answers) {
        const index = circle.indexOf(rater);
        const peers = [...circle.slice(index+1), ...circle.slice(0,index)];
        const altered = changed && step.startsWith('4-rate') && rater==='A';
        const picks = cycleSeed ? {A:'B',B:'C',C:'A'} : {A:altered?'C':'B',B:'A',C:'B'};
        for(const [i,author] of peers.entries()) {
          const entry = value.answers['AB'[i]];
          const disputed = altered && author==='B';
          const score = quick ? (author==='C'?10:9) : cycleSeed ? 8 : disputed ? 4 : {A:8,B:9,C:6}[author];
          if(quick) value.pick='AB'[peers.indexOf('C')];
          entry.sameConclusion=quick;
          entry.scores = {right:score,useful:score};
          entry.checked = 'Reviewed the total.';
          if(disputed) entry.problems = [{quote:'Total is 980.',problem:'The total is incorrect.',serious:true}];
          if(!quick && picks[rater]===author) value.pick='AB'[i];
        }
      }
      const error = misfit(schema,value);
      if (error) throw new Error(error);
      return {thread:'local-'+seat.id,value};
    }
  });
  if(quick)return {stoppedEarly:Boolean(response.stoppedEarly),winner:response.winner,agreed:response.agreed,absent:response.absent,
    actualSteps,alertRounds:response.rigor.alerts.map(a=>a.round)};
  return {seed:aliasSeed,winner:response.winner,close:response.close,tied:response.tied??false,
    conflict:response.conflictedVeto??null,alerts:response.rigor.alerts.map(a=>[a.seat,a.code]),
    finalPicks:Object.fromEntries(response.rounds.final.picks.map(p=>[p.rater,p.pick]))};
}

function checkEvidence(){
  const filing={reviews:{one:{stance:'verify',rationale:'OK',counterEvidence:'OK',confidence:95}},secondOrderConflicts:[]};
  const items=['Keep','Keep.'].map(currentRemedy=>({
    authorSeat:'a',currentConfidence:70,quote:'',quoteMatch:{kind:'not_found'},
    initialRemedy:'Keep',currentRemedy,rebuttal:{positionDelta:'maintained'},
    boardVotes:[],crossExaminations:['b','c'].map(reviewerSeat=>({reviewerSeat,stance:'challenge',confidence:90,counterEvidence:'See issue.'}))
  }));
  computeTribunalConsensus(items,2);
  const weak={...items[0],rebuttal:undefined,crossExaminations:[{reviewerSeat:'b',stance:'verify',confidence:1,counterEvidence:'OK'}]};
  computeTribunalConsensus([weak],2);
  const step='1-discover-a';
  const claims=[{step,seat:'a',round:'1-discover',text:'I ran a script to verify the total.',requireScriptIfQuantitative:true}];
  const trace=steps=>auditVerificationTraces({steps,claims,quantitative:true,hasHarnessProbe:true}).length;
  const ok={step,seatId:'a',status:'ok',verifyExecutions:0};
  return {genericProof:{flaw:crossExamFlaw(filing),alerts:lintCrossExam('a',filing).alerts},
    onePercentReview:{status:weak.status,counts:weak.peerCounts,supportScore:weak.supportScore},
    alertsWithoutExecutions:trace([ok]),alertsWithEarlierFailedAttempt:trace([{...ok,status:'failed',verifyExecutions:1},ok]),
    unanimousObjections:items.map(i=>({remedy:i.currentRemedy,status:i.status,opposed:i.peerCounts.challenge,disagreement:i.disagreementScore}))};
}

function checkRecovery(){
  const at=Date.parse('2026-01-01T12:00:00Z');
  const tests = [
    'usage limit. resets at 2026-01-01T13:30:00Z',
    'Rate limit exceeded. Retry-After: 20',
    'input is too long',
    'insufficient credits',
    'T3 offline: not ready',
    'setup failed before dispatch'
  ];
  return tests.map(message=>({message,kind:limitKind(message)??'other',afterSecondsByUsedCount:[0,1,2,3].map(k=>{
    const due=retryTime(message,at,at,k);
    return due===undefined ? null : (due-at)/1000;
  })}));
}

function checkMath() {
  // Compare the scaled recurrence to direct binomial sums, small integer pairs only.
  let checked=0, mismatches=0;
  for (let n=0; n<=50; n++) for(let gains=0; gains<=n; gains++){
    const losses=n-gains;
    let comb=1, tail=1;
    for(let i=1;i<=Math.min(gains,losses);i++){
      comb=comb*(n-i+1)/i;
      tail+=comb;
    }
    const reference=Math.min(1,2*tail/(2**n));
    if(Math.abs(exactMcNemarP(gains,losses)-reference)>1e-12) mismatches++;
    checked++;
  }
  const zeroEventUpper95 = [3,8,12,30,100,299].map(n=>({n,bound:Number((1-0.05**(1/n)).toFixed(7))}));
  return {twoSidedExactMcNemar:{checked,mismatches,absoluteTolerance:1e-12},zeroEventUpper95};
}

function rank(changed) {
  const criteria = [{id:'right'}, {id:'useful'}];
  const given = [['A','B', changed ? 4 : 9, changed ? 4 : 9], ['A','C',6,6], ['B','A',8,8],
    ['B','C',6,6], ['C','A',8,8], ['C','B',9,9]].map(([rater,author,right,useful])=>{
      const scores = {right,useful};
      return {rater, author, scores, total:total(scores,criteria)};
    });
  const picks = [{rater:'A',pick:changed?'C':'B'}, {rater:'B',pick:'A'}, {rater:'C',pick:'B'}];
  const x = decide({given,picks},criteria);
  return {AonB:given[0].scores, Apick:picks[0].pick, winner:x.order[0], close:x.close, noWinner:x.noWinner,
    conflict:x.conflictedVeto ?? null, scores:Object.fromEntries(Object.entries(x.scores).map(([k,v])=>[k,Number(v.toFixed(3))]))};
}

// Synthetic benchmark records follow the same component-test pattern as test/compare-and-ratchet.test.ts.
// Use the project's real dossier builder, file digests, exact reference grading and comparison code.
async function makeTrial(dir, key, i, variant, rep, options) {
  const id = 'solo-a';
  const c = folder(dir, 'contenders', id);
  const source = folder(temp, 'problem', String(i));
  folder(source, 'sources');
  write(join(source,'case.md'), '# Unit ' + i + '\n\n## Task\nReturn the single word OK.');
  const dossier = join(dir,'dossier');
  await buildDossier(source, dossier);
  const identity = dossierIdentity(dossier);
  const at = '2026-01-01T00:0' + rep + ':00.000Z';
  write(join(dir,'trial.json'), [{state:'completed',at,reason:''}]);
  const pass = options.passes(variant,i,rep);
  write(join(c,'answer.md'),pass ? 'OK\n' : 'WRONG\n');
  write(join(c,'telemetry.json'),{routing:{risk:'high',responsibility:'high',difficulty:'low'},
    seats:[{seatId:'a',roleKey:'solo',providerInstance:'synthetic',model:'synthetic',modelFamily:'synthetic',turnsSucceeded:1,wasReplaced:false}]});
  const drafts = {[id]:sha256(JSON.stringify(['answer.md','telemetry.json'].map(f=>sha256(readFileSync(join(c,f))))))};
  const benchmarkId = options.name + '/' + [variant,i,rep].join('-');
  const experimentDigest = sha256(benchmarkId);
  const bench = {measurementVersion:2, benchmarkId, caseName:'synthetic', title:'Fixture', startedAtIso:at, endedAtIso:at,
    allocation:{policy:'balanced',group:'same',index:1}, provenance:{...identity,experimentDigest,attempts:[at]},
    contenders:[{contenderId:id,method:'solo',rawMeanScore:50,eligibility:variant && options.block?'disqualified':'eligible',
      wallClockSec:30,estTotalTokens:variant ? options.tokens ?? 1000 : 1000}],
    diagnostics:{hold:Boolean(variant && options.block)}};
  write(join(dir,'benchmark.json'),bench);
  write(join(dir,'experiment.json'),{benchmarkHash:sha256(readFileSync(join(dir,'benchmark.json'))),experimentDigest,drafts});
  write(key,{source:'literal synthetic oracle', reviewer:'test fixture', independent:true,contentSha256:identity.contentSha256,expected:'OK'});
  gradeTrial(dir,key);
}

async function compare(options) {
  const sides = ['base','candidate'].map(s=>folder(temp, options.name, s));
  const repeats = options.repeats ?? 1;
  for (const [variant,side] of sides.entries()) {
    for (let i=0; i<(options.count ?? 8); ++i) {
      const parent = folder(side, String(i));
      if (!options.unmarked) write(join(parent,'eval-split.json'), {split:'holdout',clusterId:'example-'+i});
      for (let rep=0; rep<repeats; ++rep) {
        await makeTrial(folder(parent,'benchmarks',String(rep)),join(keysDir, 'literal-'+i+'.json'),i,variant,rep,options);
      }
    }
  }
  const x = compareExperimentSuites(...sides,{contender:'solo-a',repeats});
  return {scenario:options.name,split:options.unmarked?'unmarked':'holdout',heldAndDisqualified:Boolean(options.block),
    baseTokens:1000,candidateTokens:options.tokens??1000,
    verdict:x.verdict,reasons:x.reasons,accuracy:x.accuracy};
}

function probeCalibration() {
  const path = folder(casesDir,'uncertified','calibrations','one');
  const d = {score:90,correctness:9,critical:0,seconds:1,estimatedTokens:100};
  const sample = {contextId:sha256('sample'),completedAt:'2026-01-01T00:00:00Z',judgeFamilies:['openai','google'],
    segment:{key:sha256('topic'),risk:'low',responsibility:'low',difficulty:'low',mode:'council',preset:'custom',task:'editing'},
    results:{economy:d,standard:d,premium:d}};
  write(join(path,'observation.json'),sample);
  write(join(path,'benchmark.json'),{});
  return {admittedWithEmptyBenchmarkAndNoTrial:readObservations(root).length};
}

try {
  report.sandbox = await probeHarness();
  report.inputs = await checkInput();
  report.word = await checkWord();
  report.swarm = await checkSwarm();
  report.arbiterFailover = await checkArbiter();
  report.noDispatch = measureNoDispatch();
  report.order = checkOrder();
  report.rosters = planSizes();
  report.checklists = await probeGrades();
  report.routing = probeRouting();
  report.vote = {original:rank(false),changed:rank(true)};
  report.strictClassic = {original:await checkClassic(false),changed:await checkClassic(true),
    cyclicTies: await Promise.all(['1','2','3','4','5','6'].map(seed=>checkClassic(false,seed)))};
  report.math = checkMath();
  report.evidence = checkEvidence();
  report.quick = await checkClassic(false,undefined,true);
  report.recovery = checkRecovery();
  report.calibration = probeCalibration();
  const oneGain = (candidate,i) => candidate && i===0;
  report.comparisons = [
    await compare({name:'one gain',passes:oneGain}),
    await compare({name:'unmarked',passes:oneGain,unmarked:true}),
    await compare({name:'held and disqualified',passes:oneGain,block:true}),
    await compare({name:'one gain at ten times the token estimate',passes:oneGain,tokens:10000}),
    await compare({name:'all correct with zero candidate token estimate',passes:()=>true,tokens:0}),
    await compare({name:'all wrong but 20% fewer estimated tokens',passes:()=>false,tokens:800}),
    await compare({name:'one extra all-pass but many fewer total passes',repeats:3,
      passes:(candidate,i,rep)=> candidate ? i===0 : rep!==2}),
  ];
  // Supplemental sensitivity analysis. A nominal p-threshold on the wrong endpoint is insufficient.
  report.endpointSensitivity = await compare({name:'six extra all-pass but fourteen fewer total passes',count:16,repeats:3,
    passes:(candidate,i,rep)=> candidate ? i<6 : rep!==2});
  console.log(JSON.stringify(report,null,2));
} finally {
  unlockWritableTree(temp);
  rmSync(temp,{recursive:true,force:true});
}
