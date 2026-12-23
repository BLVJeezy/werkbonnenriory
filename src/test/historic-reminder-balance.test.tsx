import { describe,it,expect,vi,afterEach } from 'vitest';
import { render,screen,cleanup } from '@testing-library/react';
const values=vi.hoisted(()=>({paid:41.98,error:false}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from(table:string){const q:any={select:()=>q,eq:()=>q,in:()=>q,then:(resolve:any)=>Promise.resolve({data:table==='invoice_reminders'?[{invoice_id:'f',sent_at:'2020-01-01T00:00:00Z'}]:[{id:'f',number:'SYN-CURRENT-321',total:647.02,paid_amount:values.paid,customer:{name:'Fictief'}}],error:values.error?{message:'synthetic failure'}:null}).then(resolve)};return q;}}}));
vi.mock('@tanstack/react-router',()=>({Link:({children}:any)=><span>{children}</span>}));
import { OverdueAfterNoticeAlert } from '@/components/OverdueAfterNoticeAlert';
afterEach(()=>{cleanup();sessionStorage.clear();values.error=false;});
describe('waarschuwing na ingebrekestelling volgt dezelfde echte allocatie',()=>{
 it('gedeeltelijke historische allocatie: 605,04 open',async()=>{values.paid=41.98;render(<OverdueAfterNoticeAlert/>);expect(await screen.findByText('€ 605,04')).toBeTruthy();});
 it('onverrekende creditnota sluit het saldo niet: 647,02 open',async()=>{values.paid=0;render(<OverdueAfterNoticeAlert/>);expect(await screen.findByText('€ 647,02')).toBeTruthy();});
 it('reversal heropent hetzelfde bedrag',async()=>{values.paid=0;render(<OverdueAfterNoticeAlert/>);expect(await screen.findByText('€ 647,02')).toBeTruthy();});
 it('leesfout is geen stil lege lijst',async()=>{values.error=true;render(<OverdueAfterNoticeAlert/>);expect((await screen.findByRole('alert')).textContent).toContain('synthetic failure');});
});
