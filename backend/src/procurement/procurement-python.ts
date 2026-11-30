import { Injectable } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { FEATURES, MODEL } from '../demo/procurement-demo-contract.js';
import { PROCUREMENT_CONTRACT, PROCUREMENT_SOURCE_SHA256, object } from './procurement-contract.js';
import type { ProcurementSnapshot } from './procurement-contract.js';

const root = fileURLToPath(new URL('../../../',import.meta.url));
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v==='object') return `{${Object.keys(v).sort().map(k=>`${JSON.stringify(k)}:${canonical((v as Record<string,unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
function parse(stdout: string, snapshot: ProcurementSnapshot) {
  try {
    const r=object(JSON.parse(stdout),['contract','action','status','source_sha256','operation_id','feature_names','values','window','coverage','support','diagnostics',
      'unavailability','model','score','indicator','retrospective','origin','snapshot_at','history_count','history_sha256']);
    const hash=createHash('sha256').update(canonical([...snapshot.history].sort((a,b)=>a.line_number-b.line_number)),'ascii').digest('hex');
    if (r.contract!==PROCUREMENT_CONTRACT || r.action!=='analyze' || !['available','unavailable'].includes(String(r.status))
      || r.source_sha256!==PROCUREMENT_SOURCE_SHA256 || r.operation_id!==snapshot.operation.id || r.retrospective!==true || r.origin!=='synthetic'
      || r.snapshot_at!==snapshot.snapshot_at || r.history_count!==snapshot.history_count || r.history_sha256!==hash
      || JSON.stringify(r.feature_names)!==JSON.stringify(FEATURES)) throw Error();
    const window=object(r.window,['start','end','end_exclusive']);
    if(window.start!==snapshot.window.start || window.end!==snapshot.window.end || window.end_exclusive!==true) throw Error();
    const support=object(r.support,['window','item','supplier','supplier_item','business_unit']);
    if(Object.values(support).some(v=>!Number.isSafeInteger(v)||Number(v)<0||Number(v)>snapshot.history_count) || support.window!==snapshot.history_count) throw Error();
    const coverage=object(r.coverage,['start_date','end_date','complete','status']);
    if(coverage.start_date!=='2023-01-01'||coverage.end_date!=='2026-06-30'||coverage.complete!==true
      || coverage.status!==(snapshot.window.start<'2023-01-01'?'partial_window':'complete')) throw Error();
    const reasons=object(r.unavailability,['price_to_item_median_90d','price_iqr_distance_90d','item_price_relative_iqr_90d',
      'quantity_to_item_median_90d','total_to_item_median_90d','price_to_supplier_item_median_90d','supplier_lines_90d','supplier_item_lines_90d','business_unit_lines_90d']);
    if(!reasons || typeof reasons!=='object' || Array.isArray(reasons) || Object.values(reasons).some(v=>v!==null&&(typeof v!=='string'||!['partial_window','insufficient_history','zero_iqr','zero_denominator','missing_history'].includes(v)))) throw Error();
    const diagnostics=object(r.diagnostics,['item','supplier_item']);
    const item=object(diagnostics.item,['unit_price','quantity','line_total']);
    const pair=object(diagnostics.supplier_item,['unit_price']);
    for(const stats of [...Object.values(item),pair.unit_price])if(stats!==null){
      const s=object(stats,['q1','median','q3','iqr','mad']);
      if(Object.values(s).some(v=>typeof v!=='number'||!Number.isFinite(v)||v<0)
        || Number(s.q1)>Number(s.median)||Number(s.median)>Number(s.q3))throw Error();
    }
    if(r.status==='available') {
      if(coverage.status!=='complete' || Number(support.item)<20 || item.unit_price===null||item.quantity===null
        || !Array.isArray(r.values)||r.values.length!==5||r.values.some(v=>typeof v!=='number'||!Number.isFinite(v))
        || FEATURES.some(f=>reasons[f]!==null) || typeof r.score!=='number'||!Number.isFinite(r.score)) throw Error();
      const m=object(r.model,['id','sha256','metadata_sha256','score_convention']);
      if(m.id!==MODEL.artifact_id||m.sha256!==MODEL.model_sha256||m.metadata_sha256!==MODEL.metadata_sha256||m.score_convention!=='-score_samples') throw Error();
    } else if(r.values!==null||r.score!==null||r.model!==null||!FEATURES.some(f=>typeof reasons[f]==='string')) throw Error();
    const indicator=object(r.indicator,['label','value','scale','method','status','reason','interpretation','reference']);
    if(indicator.label!=='Indicador de risco estimado (0–100)' || indicator.scale!=='0-100'
      || indicator.method!=='empirical_midrank_percentile' || typeof indicator.interpretation!=='string'
      || indicator.interpretation.length>240) throw Error();
    if(indicator.status==='available') {
      const reference=object(indicator.reference,['calibration_id','period_start','period_end_exclusive','sample_count',
        'blind_holdout','previously_explored','source_sha256','model_sha256']);
      const model=object(r.model,['id','sha256','metadata_sha256','score_convention']);
      if(r.status!=='available' || typeof indicator.value!=='number' || !Number.isFinite(indicator.value)
        || indicator.value<0 || indicator.value>100 || indicator.reason!==null
        || reference.calibration_id!=='procurement_v2_if_validation_2025_percentile_v1'
        || reference.period_start!=='2025-01-01' || reference.period_end_exclusive!=='2026-01-01'
        || !Number.isSafeInteger(reference.sample_count) || Number(reference.sample_count)<1000
        || reference.blind_holdout!==false || reference.previously_explored!==true
        || reference.source_sha256!==PROCUREMENT_SOURCE_SHA256 || reference.model_sha256!==model.sha256) throw Error();
    } else if(indicator.status==='unavailable') {
      if(indicator.value!==null || indicator.reference!==null
        || !['analysis_unavailable','reference_unavailable'].includes(String(indicator.reason))
        || (r.status==='unavailable' && indicator.reason!=='analysis_unavailable')
        || (r.status==='available' && indicator.reason!=='reference_unavailable')) throw Error();
    } else throw Error();
    return r;
  } catch { throw Error('PROC_ANALYSIS_INVALID'); }
}
@Injectable()
export class ProcurementPython implements OnModuleDestroy {
  private child?: ChildProcess;
  private stopping=false;
  private abort?: (code:string)=>void;
  async run(snapshot: ProcurementSnapshot): Promise<Record<string,unknown>> {
    if(this.stopping) throw Error('PROC_ANALYSIS_UNAVAILABLE');
    if(this.child) throw Error('PROC_BUSY');
    const input=JSON.stringify({contract:PROCUREMENT_CONTRACT,action:'analyze',snapshot});
    if(Buffer.byteLength(input)>16*1024*1024) throw Error('PROC_ANALYSIS_INVALID');
    const env:NodeJS.ProcessEnv={};
    for(const key of ['SystemRoot','WINDIR','TEMP','TMP']) if(process.env[key]) env[key]=process.env[key];
    return new Promise((resolve,reject)=>{
      let timer:ReturnType<typeof setTimeout>|undefined; let killed=false; let settled=false;
      const rejectSafe=(code:string)=>{ if(!settled){settled=true; reject(Error(code));} };
      this.abort=(code)=>{rejectSafe(code);clearTimeout(timer);if(!killed){killed=true;try{this.child?.kill('SIGKILL');}catch{ /* close remains authoritative */ }}};
      try {
        this.child=execFile(join(root,'.venv-procurement',process.platform==='win32'?'Scripts/python.exe':'bin/python'),
          ['-I','-B','-X','utf8',join(root,'ml/procurement_v2/integrated_runner.py')],
          {cwd:root,shell:false,windowsHide:true,env,encoding:'utf8',maxBuffer:65536,killSignal:'SIGKILL'},(error,stdout,stderr)=>{
            if(settled) return;
            if(error||stderr||Buffer.byteLength(stdout)>65536) return rejectSafe('PROC_ANALYSIS_UNAVAILABLE');
            try{const result=parse(stdout,snapshot);settled=true;resolve(result);}catch{rejectSafe('PROC_ANALYSIS_INVALID');}
          });
        const current=this.child;
        current.once('close',()=>{clearTimeout(timer);if(this.child===current){this.child=undefined;this.abort=undefined;}rejectSafe('PROC_ANALYSIS_UNAVAILABLE');});
        current.stdin?.once('error',()=>this.abort?.('PROC_ANALYSIS_UNAVAILABLE'));
        timer=setTimeout(()=>this.abort?.('PROC_ANALYSIS_TIMEOUT'),30000);timer.unref();
        if(!current.stdin) this.abort('PROC_ANALYSIS_UNAVAILABLE'); else current.stdin.end(input,'utf8');
      } catch { if(this.child) this.abort?.('PROC_ANALYSIS_UNAVAILABLE'); else {this.abort=undefined;rejectSafe('PROC_ANALYSIS_UNAVAILABLE');} }
    });
  }
  onModuleDestroy(){this.stopping=true;this.abort?.('PROC_ANALYSIS_UNAVAILABLE');}
}
