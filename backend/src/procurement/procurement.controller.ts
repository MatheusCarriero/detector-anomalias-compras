import { Controller, Get, Post, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request,Response } from 'express';
import { PurchaseLocalGuard } from '../purchases/purchase-http.js';
import { ProcurementRepository } from './procurement.repository.js';
import { ProcurementPython } from './procurement-python.js';
import { PROCUREMENT_CONTRACT, object } from './procurement-contract.js';
import { ProcurementHttpFilter, ProcurementHttpError, value } from './procurement-http.js';
import { parseUnifiedQuery } from './procurement-unified-contract.js';
function noQuery(req:Request){if(Object.keys(req.query).length)throw new ProcurementHttpError('PROC_INVALID');}
@Controller('procurement')
@UseGuards(PurchaseLocalGuard)
@UseFilters(ProcurementHttpFilter)
export class ProcurementController {
  constructor(@Inject(ProcurementRepository)private readonly repository:ProcurementRepository,
    @Inject(ProcurementPython)private readonly python:ProcurementPython){}
  @Get('history')async unifiedList(@Req()req:Request){
    const query=req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')+1):'';
    return value(await this.repository.unifiedList(parseUnifiedQuery(query)));
  }
  @Get('history/:origin/:id')async unifiedGet(@Param('origin')origin:string,@Param('id')id:string,@Req()req:Request){
    noQuery(req);return value(await this.repository.unifiedGet(origin,id));
  }
  @Get('history/:origin/:id/analysis/latest')async latestAnalysis(@Param('origin')origin:string,@Param('id')id:string,@Req()req:Request){
    noQuery(req);return value(await this.repository.latestAnalysis(origin,id));
  }
  @Get('dashboard')async dashboard(@Req()req:Request){
    noQuery(req);return value(await this.repository.dashboard());
  }
  @Get('catalog')async catalog(@Req()req:Request){noQuery(req);return value(await this.repository.catalog());}
  @Post('history/imported/:id/analysis')async analyzeImported(@Param('id')id:string,@Req()req:Request,@Res({passthrough:true})res:Response){
    noQuery(req);object(req.body as unknown,[]);
    const snapshot=value(await this.repository.importedSnapshot(id));
    const analysis=await this.python.runImported(snapshot);
    const saved=value(await this.repository.saveAnalysis('imported',id,analysis));res.status(200);return saved;
  }
  @Post('operations')async create(@Req()req:Request,@Res({passthrough:true})res:Response){
    noQuery(req);const result=value(await this.repository.create(req.body as unknown));res.status(result.outcome==='created'?201:200);
    return {contract:PROCUREMENT_CONTRACT,...result};
  }
  @Get('operations/by-key/:key')async byKey(@Param('key')key:string,@Req()req:Request){noQuery(req);return {contract:PROCUREMENT_CONTRACT,operation:value(await this.repository.getByKey(key))};}
  @Get('operations/:id')async get(@Param('id')id:string,@Req()req:Request){noQuery(req);return {contract:PROCUREMENT_CONTRACT,operation:value(await this.repository.get(id))};}
  @Get('operations/:id/history')async history(@Param('id')id:string,@Req()req:Request){noQuery(req);return {contract:PROCUREMENT_CONTRACT,...value(await this.repository.snapshot(id))};}
  @Post('operations/:id/analysis')async analyze(@Param('id')id:string,@Req()req:Request,@Res({passthrough:true})res:Response){
    noQuery(req);if(!req.body||typeof req.body!=='object'||Array.isArray(req.body)||Object.keys(req.body).length)throw new ProcurementHttpError('PROC_INVALID');
    const snapshot=value(await this.repository.snapshot(id));
    const analysis=await this.python.run(snapshot);
    const saved=value(await this.repository.saveAnalysis('registered',id,analysis));res.status(200);return saved;
  }
  @Get('operations')async list(@Req()req:Request){
    if(Object.keys(req.query).some(k=>!['limit','after_recorded_at','after_id'].includes(k)))throw new ProcurementHttpError('PROC_INVALID');
    const lim=req.query.limit??'20';const date=req.query.after_recorded_at;const id=req.query.after_id;
    if(typeof lim!=='string'||!/^(?:[1-9][0-9]?|100)$/.test(lim)||(date===undefined)!==(id===undefined)
      ||(date!==undefined&&(typeof date!=='string'||typeof id!=='string')))throw new ProcurementHttpError('PROC_INVALID');
    return {contract:PROCUREMENT_CONTRACT,...value(await this.repository.list(Number(lim),date?{recorded_at:date as string,id:id as string}:undefined))};
  }
}
