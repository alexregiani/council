// Exercise the unchanged CLI with the repository's fake T3 provider only.
// No real provider calls, customer data or live scheduler. Node >=22.18 on macOS or Linux.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { unlockWritableTree } from '../../lib/harness.ts';
import { gradeTrial } from '../../lib/outcomes.ts';

const project = resolve(import.meta.dirname, '../..');
const temp = mkdtempSync(join(tmpdir(), 'council-audit-cli-'));
const root = join(temp, 'root');
const sandbox = join(temp,'neutral');
const env = { HOME:temp, TMPDIR:temp, PATH:process.env.PATH, FAKE_T3:root, COUNCIL_SANDBOX_DIR:sandbox,
  T3CODE_CLI_PATH:join(project,'test','fake-t3.ts'), COUNCIL_NOTIFICATIONS:'off' };
const json = p => JSON.parse(readFileSync(p,'utf8'));
const invoke = (...args) => spawnSync(process.execPath,[join(root,'bin','council.ts'),...args],
    {cwd:root,env,encoding:'utf8',timeout:90000});
const council = (...args) => {
  const r = invoke(...args);
  if (r.status!==0) throw new Error([r.error,r.stderr,r.stdout].join('\n').slice(-1000));
  return r.stdout;
};
function run(name,probe){
  const dir = join(root,'cases',name);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'case.md'),'# Synthetic accounting\n\n## Task\nRecalculate the total of 900 and 80. Return the answer in prose.');
  const trigger = join(root,'run-verify');
  if (probe) writeFileSync(trigger,'enabled');
  else rmSync(trigger,{force:true});
  council('start',name,'--mode','tribunal','--preset','accountants','--reviewers','2','--rotation','strict','--no-auto-resume');
  const runs = join(dir,'runs');
  const run = join(runs,readdirSync(runs)[0]);
  const result = json(join(run,'result.json'));
  const raw = json(join(run,'steps','telemetry-raw.json'));
  const discovery = readdirSync(join(run,'steps')).find(f=>f.startsWith('1-discover-') && f.endsWith('.json'));
  const cached = json(join(run,'steps',discovery));
  return {
    mode: probe ? 'unrelated calculation from fake-t3.ts' : 'zero executions', answer: result.answer,
    includesCorrectTotal: String(result.answer).includes('980'), status:result.verification.status,
    reasons:result.verification.reasons, approvals:result.verification.approvals,
    traceAlerts:result.rigor.alerts.filter(x=>x.code==='UNVERIFIED_ARITHMETIC').length,
    totalExecutions:raw.steps.reduce((n,s)=>n+s.verifyExecutions,0),
    checks:result.artifacts.checks.map(c=>[c.kind,c.passed]),
    cachedDiscoveryBound:Boolean(cached.binding && cached.responseDigest),
    draftVerificationDispatches:raw.dispatches.filter(d=>d.step.startsWith('5-verify-')).map(d=>d.operation).sort()
  };
}

function mockBenchmark(){
  const name='simulated';
  const dir=join(root,'cases',name);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'case.md'),'# Simulated ledger\nJournal format: en-US USD 2\n\n## Task\nSupply journal entries in a balanced table.');
  rmSync(join(root,'run-verify'),{force:true});
  const args=['benchmark',name,'--methods','solo,bo3,council,tribunal','--preset','accountants','--rotation','strict',
    '--rotation-index','1','--reviewers','2','--holdout','--seats-file',join(root,'seats.grok.json'),'--no-auto-resume'];
  const planText=council(...args,'--dry-run');
  const plan=JSON.parse(planText.slice(planText.indexOf('{')));
  const calls=()=>readFileSync(join(root,'calls.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s)).filter(x=>['start','send'].includes(x.verb));
  const before=calls().length;
  council(...args);
  const actual=calls().length-before;
  const parent=join(dir,'benchmarks');
  const bench=join(parent,readdirSync(parent)[0]);
  const b=json(join(bench,'benchmark.json'));
  const archive=join(temp,'incomplete-archive');
  // Simulate an incomplete export. All original files stay untouched.
  cpSync(bench,archive,{recursive:true,filter:src=>src!==join(bench,'dossier')});
  const checklist=join(temp,'simple.checklist.json');
  writeFileSync(checklist,JSON.stringify({source:'synthetic fixture',reviewer:'fixture',independent:true,
    contentSha256:b.provenance.contentSha256,positiveChecks:[{id:'word',description:'placeholder present',mustMatchAny:['Words']}],
    requireArtifactChecksPass:true}));
  const complete=gradeTrial(bench,undefined,undefined,checklist);
  let incomplete;
  try { const x=gradeTrial(archive,undefined,undefined,checklist);incomplete={reviewed:x.reviewed,correct:x.correct}; }
  catch(e) {incomplete={rejected:true,reason:e.message};}
  return {
    roster:'seats.grok.json via fake CLI, fixed first rotation row, all four methods',
    plannedJudgeFilings:plan.plannedJudgeFilings, reviewers:plan.allocation.reviewers,arbiter:plan.allocation.arbiter,
    outside:plan.outsideJudgeIds,methods:b.contenders.map(c=>({id:c.contenderId,steps:c.logicalSteps,eligibility:c.eligibility})).sort((a,b)=>a.id.localeCompare(b.id)),
    observedFakeDispatches:actual,reportedDispatches:b.execution.t3Turns,reportedLogicalSteps:b.execution.logicalSteps,
    billedTokens:b.execution.billedTokens,actualCost:b.execution.cost,
    complete:{reviewed:complete.reviewed,correct:complete.correct},missingMasterDossier:incomplete
  };
}

// Additional stress tests. Kept separate from the original 60 acceptance conditions.
function recovery(){
  const dir = join(root,'cases','recovery');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'case.md'),'# Audit control\n\n## Task\nRecalculate 900 plus 80.');
  const args=['start','recovery','--mode','tribunal','--preset','accountants','--reviewers','2',
    '--rotation','strict','--rotation-index','1','--no-auto-resume'];
  writeFileSync(join(root,'down'),'^.*gpt');
  writeFileSync(join(root,'failure-message'),'This conversation is open in another Codex client.');
  const failed=invoke(...args);
  if(failed.status!==1 || !/another Codex client/.test(failed.stderr+failed.stdout))
    throw new Error('Did not observe the simulated client conflict. '+failed.stderr.slice(-400));
  const stamp=readdirSync(join(dir,'runs'))[0];
  const run=join(dir,'runs',stamp);
  const pause=json(join(run,'pause.json'));
  const raw=()=>json(join(run,'steps','telemetry-raw.json'));
  const before=raw();
  const failure=before.steps.find(s=>s.status==='failed' && s.seatId==='gpt');
  if(!failure)throw new Error('Simulated failure missing from telemetry');
  const healthy=new Set(before.steps.filter(s=>s.status==='ok').map(s=>s.step));
  rmSync(join(root,'down'));
  rmSync(join(root,'failure-message'));
  council('resume','recovery','--run',stamp,'--no-auto-resume');
  const after=raw();
  return {
    scenario:'one synthetic client lock in discovery, released before manual resume',
    pause:pause.state,stepAttempts:failure.attempts,
    failedDispatches:before.dispatches.filter(d=>d.step===failure.step).map(d=>[d.reason,d.outcome]),
    savedHealthyFilings:healthy.size,
    previouslySuccessfulStepsDispatchedAgain:after.dispatches.slice(before.dispatches.length).filter(d=>healthy.has(d.step)).length,
    resumed:existsSync(join(run,'result.json'))
  };
}

function calibration(){
  const dir=join(root,'cases','calibration');
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'case.md'),'# Synthetic design task\n\n## Task\nRewrite the invitation to a picnic.');
  writeFileSync(join(dir,'eval-split.json'),JSON.stringify({split:'dev'}));
  const args=['calibration','--mode','tribunal','--preset','design','--seats-file',join(root,'seats.grok.json')];
  council('calibrate',...args,'--no-auto-resume');
  const parent=join(dir,'calibrations');
  const bench=join(parent,readdirSync(parent)[0]);
  const b=json(join(bench,'benchmark.json'));
  const o=json(join(bench,'observation.json'));
  const plan=JSON.parse(council('plan',...args,'--rotation','fixed'));
  return {
    fixture:'four-family fake CLI, tribunal, fixed, dev',
    tiers:Object.keys(o.results).sort(),judgeFamilies:o.judgeFamilies.slice().sort(),outsideJudges:b.outsideJudgeIds,
    judgeOrder:b.allocation.judgeOrder,dispatches:b.execution.t3Turns,
    sameInputMatchedObservations:plan.decision.evidence?.cases,tierSource:plan.decision.source
  };
}

function selfAuditPreview(){
  const name = join(root,'cases','self-improve');
  mkdirSync(join(name,'sources'),{recursive:true});
  const sentinel=join(name,'sources','old-note.md');
  const brief=join(name,'case.md');
  writeFileSync(sentinel,'fixture');
  writeFileSync(brief,'fixture');
  council('self-improve','--no-web','--dry-run');
  return {previousSourceRetained:existsSync(sentinel),previousBriefUnchanged:readFileSync(brief,'utf8')==='fixture'};
}

try {
  mkdirSync(root);
  for (const part of ['bin','lib','seats.json','seats.grok.json','package.json']) cpSync(join(project,part),join(root,part),{recursive:true});
  symlinkSync(join(project,'node_modules'),join(root,'node_modules'));
  if (!existsSync(env.T3CODE_CLI_PATH)) throw new Error('Requires repository stand-in');
  const results = [run('no-probes',false),run('unrelated-probes',true)];
  console.log(JSON.stringify({kind:'synthetic strict tribunal and benchmark using only the repository test double',results,
    benchmark:mockBenchmark(),selfAuditDryRun:selfAuditPreview(),recovery:recovery(),calibration:calibration()},null,2));
} finally {
  unlockWritableTree(temp);
  rmSync(temp,{recursive:true,force:true});
}
