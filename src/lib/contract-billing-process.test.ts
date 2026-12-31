import {expect,it,vi} from 'vitest';
vi.mock('./invoice-sending.server',()=>({sendOne:vi.fn()}));
import {sendOne} from './invoice-sending.server';
import {processContractBilling} from './contract-billing.server';
it('herverwerking maakt geen tweede factuur voor een reeds gefactureerde beurt',async()=>{
 const rpc=vi.fn();
 const job={work_order_id:'beurt',contract_id:'contract',invoice_id:'bestaande-factuur',status:'created'};
 const chain:any={select:()=>chain,in:()=>chain,order:()=>chain,limit:async()=>({data:[job],error:null}),update:()=>chain,eq:()=>chain,or:()=>chain,maybeSingle:async()=>({data:job,error:null}),then:(resolve:any)=>resolve({error:null})};
 const sb:any={from:vi.fn(()=>chain),rpc};
 expect(await processContractBilling(sb,false)).toEqual({created:0,sent:0});expect(rpc).not.toHaveBeenCalled();
});
it.each([['niet_uitgereikt',0],[null,1]])('de cron verstuurt een nagekeken contractfactuur niet vanzelf (%s)',async(issue_review,sent)=>{
 vi.mocked(sendOne).mockReset().mockResolvedValue({id:'f',ok:true,via:'email'});
 const job={work_order_id:'beurt',contract_id:'contract',invoice_id:'f',status:'error'};
 const chain:any={select:()=>chain,in:()=>chain,order:()=>chain,limit:async()=>({data:[job],error:null}),update:()=>chain,eq:()=>chain,or:()=>chain,maybeSingle:async()=>({data:job,error:null}),single:async()=>({data:{id:'f',status:'concept',issue_date:'2026-12-31',okioki_sent_at:'2026-12-31',issue_review},error:null}),then:(resolve:any)=>resolve({error:null})};
 expect((await processContractBilling({from:()=>chain} as any)).sent).toBe(sent);expect(sendOne).toHaveBeenCalledTimes(sent);
});
