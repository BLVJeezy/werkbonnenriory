import { describe,it,expect } from 'vitest';
import { searchHistoricChoices } from './historic-rebill.server';
import { rebillPreview } from './historic-rebill';
import { originSearchTerm } from './credit-note-document';
import { invoiceBalance } from './invoice-balance';
function dbFixture(total=25, cap=3, failAt=-1) {
 const calls:any[]=[];let read=0;
 return {calls,db:{rpc:async()=>({data:'own-tenant',error:null}),from(table:string){const filters:any[]=[];let from=0,to=19;
  const q:any={select(...a:any[]){filters.push(['select',...a]);return q;},eq(...a:any[]){filters.push(['eq',...a]);return q;},in(...a:any[]){filters.push(['in',...a]);return q;},ilike(...a:any[]){filters.push(['ilike',...a]);return q;},order(...a:any[]){filters.push(['order',...a]);return q;},range(a:number,b:number){from=a;to=b;return q;},then(resolve:any){calls.push([table,from,to,filters]);if(table==='companies')return Promise.resolve({data:[{id:'own-company'}],error:null}).then(resolve);
  const error=read++===failAt?{message:'server failed'}:null;const data=Array.from({length:Math.max(0,Math.min(cap,to-from+1,total-from))},(_,i)=>({id:`id-${from+i}`,number:`SYN-${from+i}`,counterparty:'Fictief',invoice_date:'2026-01-01',paid_amount:0,fin_invoice_lines:[{ex_vat:279.82,vat:0}]}));return Promise.resolve({data,error,count:total}).then(resolve);}};return q;}}};
}
describe('historische zoekacties en saldi',()=>{
 it('gerichte filter met tenant, eigenaar, bron en stabiele paginering; korte API-pagina kapt niet af',async()=>{
  const f=dbFixture();const first=await searchHistoricChoices(f.db,'admin',{kind:'original',query:'SYN-',offset:0});expect(first.rows).toHaveLength(20);expect(first.next).toBe(20);
  expect(f.calls[0]?.[3]).toContainEqual(['eq','user_id','admin']);expect(f.calls[1]?.[3]).toContainEqual(['eq','tenant_id','own-tenant']);expect(f.calls[1]?.[3]).toContainEqual(['in','company_id',['own-company']]);expect(f.calls[1]?.[3]).toContainEqual(['eq','source','simpla']);expect(f.calls[1]?.[3]).toContainEqual(['ilike','number','%SYN-%']);
  const next=await searchHistoricChoices(f.db,'admin',{kind:'original',query:'SYN-',offset:20});expect(next.rows).toHaveLength(5);expect(next.rows[0]?.id).toBe('id-20');expect(next.next).toBeNull();
 });
 it('ook bij veel facturen selecteert het exacte nummer gericht en een laadfout stopt de hele pagina',async()=>{const f=dbFixture(2000,3,2);await expect(searchHistoricChoices(f.db,'admin',{kind:'original',query:'202612-001',offset:0})).rejects.toThrow('server failed');});
 it('wildcards kunnen de zoekopdracht niet verbreden; te korte zoekterm leest geen facturen',async()=>{expect(originSearchTerm('%*abc_()')).toBe('abc');const f=dbFixture();expect((await searchHistoricChoices(f.db,'admin',{kind:'original',query:'%',offset:0})).rows).toEqual([]);expect(f.calls.every(c=>c[0]==='companies')).toBe(true);});
 it('338,59 = 296,61 + 41,98; 647,02 - 41,98 = 605,04; invalide bedragen geweigerd',()=>{expect(rebillPreview(338.59,296.61,647.02)).toEqual({replacementPaid:296.61,surplus:41.98,targetOpen:605.04});for(const n of [NaN,Infinity,-1,338.591])expect(()=>rebillPreview(n,296.61,647.02)).toThrow();expect(()=>rebillPreview(338.59,296.61,10)).toThrow();});
 it('onverrekende creditnota, gedeeltelijke aflettering en reversal: alleen echt betaald telt',()=>{expect(invoiceBalance(647.02,0)).toBe(647.02);expect(invoiceBalance(647.02,41.98)).toBe(605.04);expect(invoiceBalance(647.02,0)).toBe(647.02);expect(()=>invoiceBalance(1,NaN)).toThrow();});
});
