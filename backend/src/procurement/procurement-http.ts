import { Catch, HttpException } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { PROCUREMENT_CONTRACT } from './procurement-contract.js';
import type { ProcurementResult } from './procurement-contract.js';
const messages={ PROC_INVALID:[400,'Dados inválidos ou fora do período retrospectivo.'],PROC_NOT_FOUND:[404,'Operação não encontrada.'],
  PROC_CONFLICT:[409,'A chave já identifica outro conteúdo. Preserve o cadastro anterior.'],PROC_SOURCE_UNAVAILABLE:[503,'A fonte histórica ainda não está publicada.'],
  PROC_PERMISSION:[503,'Consulta indisponível. Verifique a implantação autorizada.'],PROC_INTEGRITY:[500,'Não foi possível confirmar a integridade dos dados.'],
  PROC_BUSY:[409,'Há uma análise em andamento. Aguarde sua conclusão.'],PROC_STORAGE:[503,'Operação não confirmada. Consulte a mesma chave antes de reenviar.'],
  PROC_ANALYSIS_INVALID:[502,'Resposta de análise inválida. O cadastro permanece preservado.'],PROC_ANALYSIS_TIMEOUT:[504,'A análise excedeu o prazo. O cadastro permanece preservado.'],
  PROC_ANALYSIS_UNAVAILABLE:[503,'Análise indisponível. Confira o ambiente Python isolado e o artefato confiável.'],
  PROC_LOCAL_ONLY:[403,'Disponível somente no ambiente local autorizado.'] } as const;
export class ProcurementHttpError extends HttpException {
  constructor(code:keyof typeof messages){const [status,message]=messages[code];super({contract:PROCUREMENT_CONTRACT,error:{code,message}},status);}
}
export function value<T>(result:ProcurementResult<T>):T {if(result.ok)return result.value;throw new ProcurementHttpError(result.error.code);}
@Catch()
export class ProcurementHttpFilter implements ExceptionFilter {
  catch(error:unknown,host:ArgumentsHost){
    let safe:ProcurementHttpError;
    if(error instanceof ProcurementHttpError)safe=error;
    else if(error instanceof Error && Object.hasOwn(messages,error.message))safe=new ProcurementHttpError(error.message as keyof typeof messages);
    else safe=new ProcurementHttpError(error instanceof HttpException && error.getStatus()===403?'PROC_LOCAL_ONLY'
      :error instanceof HttpException && error.getStatus()===400?'PROC_INVALID':'PROC_STORAGE');
    host.switchToHttp().getResponse<Response>().set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).status(safe.getStatus()).json(safe.getResponse());
  }
}
