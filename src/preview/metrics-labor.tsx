import React from 'react';
import type {DTO} from '../shared/contracts/types';
import {laborMoney,laborDurationText} from '../shared/client/support-labor-summary';
import {trafficNames} from './metrics-insights';
export function SupportLaborSummary({data}:{data:DTO<'SupportLaborSummary'>}){
 return <section className='metrics-sheet metrics-labor' aria-label='已记录支持人工成本'><div className='metrics-section-head'><h2>已记录支持人工成本</h2><span>{trafficNames[data.traffic_group]}</span></div>
 <p className='metrics-note'>员工申报并有原工单审计的记录，金额只累计独立批准且未作废项。这里是已记录支持工作的子集，无法证明实际连续劳动或覆盖全部人工。</p>
 <p className='metrics-cost'><span>¥</span> <strong data-testid='labor-approved-cost'>{laborMoney(data.approved_cost_micro)}</strong></p><p className='metrics-note'>人民币元，保留六位小数；按工时结束时间入窗，包含开始时点、排除结束时点。与订单创建、平台预留的窗口口径不同，不能相加当作完整总成本。</p>
 <dl className='metrics-issues'><div><dt>已记录条目</dt><dd data-testid='labor-recorded'>{data.recorded_entries}</dd></div><div><dt>待审 / 批准有效 / 驳回 / 已作废</dt><dd data-testid='labor-states'>{data.pending_entries} / {data.approved_entries} / {data.rejected_entries} / {data.voided_entries}</dd></div><div><dt>有效批准记录涉及的订单</dt><dd>{data.approved_orders}</dd></div><div><dt>有效批准时长</dt><dd data-testid='labor-duration'>{laborDurationText(data.approved_duration_ms)}</dd></div><div><dt>完整总成本 / 真正全程自助成功率</dt><dd>未计算 / 未测量</dd></div></dl>
 {data.recorded_entries===0?<p className='metrics-note metrics-labor-empty'>本窗口该分组没有已登记工时；显示零仅表示记录子集为空，不能证明没有人工介入或成本。</p>:data.approved_entries===0?<p className='metrics-note'>本窗口没有有效批准项；零元只表示已批准子集为空，待审、驳回或作废工时不计入金额。</p>:null}
 <p className='metrics-note'>记录反映读取时的当前审批与分组状态，不是历史时点快照。实际人员身份、完整工时采集和基础设施等费用仍须单独核验。</p></section>;
}
