import type {DTO} from '../contracts/types';
import type {ClientSession} from './session';
import {ClientError} from './api';
interface DeletionJournal {version:1;request_id:string;deletion_id:string|null}
const journalKey='privacy-deletion';
export const deletionStateText:Record<DTO<'PrivacyDeletionState'>,string>={
  REQUESTED:'删除申请已受理',PROCESSING:'正在清理受控资料',PARTIAL_BLOCKED:'部分清理仍待核验',COMPLETED:'删除结果已确认',
};
export class PrivacyDeletionTracker {
  private readonly buyer:string;private readonly key:string;
  constructor(private readonly client:ClientSession){
    if(!client.api.userId)throw new ClientError('SESSION_REQUIRED','请先登录后查看隐私请求');
    this.buyer=client.api.userId;this.key=`ypcc:${client.host.platform}:${this.buyer}:${journalKey}`;
  }
  private scope():void{if(this.client.api.userId!==this.buyer)throw new ClientError('PRIVACY_ACCOUNT_CHANGED','账户已变化，请重新查看本人隐私请求');}
  private read():DeletionJournal|null{
    this.scope();const value=this.client.host.storage.get<DeletionJournal>(this.key);if(value===null)return null;
    if(!value||typeof value!=='object'||Array.isArray(value)||value.version!==1||!/^privacy-request-[a-z0-9-]{8,100}$/.test(value.request_id)||value.deletion_id!==null&&!/^deletion_[a-f0-9]{32}$/.test(value.deletion_id))
      throw new ClientError('PRIVACY_RECORD_INVALID','本机隐私请求记录不完整，请联系支持核对原请求');
    return {version:1,request_id:value.request_id,deletion_id:value.deletion_id};
  }
  private save(record:DeletionJournal):void{this.scope();this.client.host.storage.set(this.key,record);}
  private async response(record:DeletionJournal,result:DTO<'PrivacyDeletion'>):Promise<DTO<'PrivacyDeletion'>>{
    this.scope();const current=this.read();
    if(!current||current.request_id!==record.request_id||(current.deletion_id!==record.deletion_id&&current.deletion_id!==result.deletion_id))throw new ClientError('PRIVACY_REQUEST_CHANGED','本机删除请求已变化，请查询当前原请求');
    if(!/^deletion_[a-f0-9]{32}$/.test(result.deletion_id)||record.deletion_id&&result.deletion_id!==record.deletion_id)
      throw new ClientError('PRIVACY_RESPONSE_CHANGED','删除回执与原请求不一致，请核对本人原请求');
    this.save({...record,deletion_id:result.deletion_id});return result;
  }
  /** A missing ID after uncertain POST reuses the original persisted intent. */
  async restore():Promise<DTO<'PrivacyDeletion'>|null>{
    const record=this.read();if(!record)return null;
    const result=record.deletion_id?await this.client.api.call('getPrivacyDeletion',{params:{deletion_id:record.deletion_id}})
      :await this.client.api.call('requestPrivacyDeletion',{body:{scope:'ACCOUNT_MEDIA',acknowledge_inflight_contract:true},key:this.client.intent('privacy-deletion',{request_id:record.request_id})});
    return this.response(record,result);
  }
  async request():Promise<DTO<'PrivacyDeletion'>>{
    const existing=this.read();if(existing)return (await this.restore())!;
    const record:DeletionJournal={version:1,request_id:`privacy-request-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,14)}`,deletion_id:null};
    this.save(record);return (await this.restore())!;
  }
  /** Only an explicit new user confirmation can start a later account deletion. */
  async requestNew():Promise<DTO<'PrivacyDeletion'>>{
    const previous=await this.restore();if(previous&&previous.state!=='COMPLETED')throw new ClientError('PRIVACY_REQUEST_PENDING','原删除请求仍在处理，请先查询原请求');
    this.scope();const current=this.read();
    if(previous&&current?.deletion_id!==previous.deletion_id)throw new ClientError('PRIVACY_REQUEST_CHANGED','原删除请求已变化，请重新核对');
    this.client.host.storage.remove(this.key);return this.request();
  }
}
