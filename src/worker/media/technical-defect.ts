import {AppError} from '../../api/lib/errors.js';
/** Only thrown after matching immutable artifact bytes and source bindings. */
export class TechnicalMediaDefect extends AppError {
  constructor(public readonly artifactId:string,public readonly slotId:string,public readonly phase:'PRODUCTION'|'POST',code:string){
    super(code,'原候选存在可定位的技术文件缺陷',422);
  }
}
