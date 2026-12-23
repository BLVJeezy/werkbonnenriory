import { describe,it,expect } from 'vitest';
import { receiptMode,evidenceAmount,historicRebillSchema } from './historic-rebill';
const u=(n:number)=>`00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
const old={id:u(11),amount:279.82,paid:0,status:'open'};
const base={original:u(11),credit:u(12),replacement:u(13),bank:u(15),surplusInvoice:u(14),surplusAmount:41.98,sourceCustomer:u(17),targetCustomer:u(18),confirmSwitch:true,key:'k'};
describe('wijze van ontvangst bij historische herfacturatie',()=>{
 it('geboekte ontvangst zonder koppeling + volledig open oude factuur = ongekoppeld',()=>{expect(receiptMode({linked:null,booked:true,amount:338.59},old)).toBe('ongekoppeld');});
 it('ontvangst gekoppeld aan volledig betaalde oude factuur = gekoppeld',()=>{expect(receiptMode({linked:u(11),booked:true,amount:338.59},{...old,paid:279.82,status:'betaald'})).toBe('gekoppeld');});
 it('weigert elke andere combinatie in plaats van te raden',()=>{
  expect(()=>receiptMode({linked:null,booked:false,amount:338.59},old)).toThrow(/nog niet geboekt/);
  expect(()=>receiptMode({linked:u(99),booked:true,amount:338.59},old)).toThrow(/andere factuur/);
  expect(()=>receiptMode({linked:null,booked:true,amount:338.59},{...old,paid:100})).toThrow(/gedeeltelijke/);
  expect(()=>receiptMode({linked:null,booked:true,amount:338.59},{...old,paid:279.82,status:'betaald'})).toThrow(/gedeeltelijke/);
  expect(()=>receiptMode({linked:u(11),booked:true,amount:338.59},old)).toThrow(/niet volledig betaald/);
  expect(()=>receiptMode({linked:null,booked:true,amount:200},old)).toThrow(/lager/);
 });
 it('bewijsbedrag: alleen exact centen, komma of punt',()=>{
  expect(evidenceAmount('338,59')).toBe(338.59);expect(evidenceAmount(' € 338.59 ')).toBe(338.59);expect(evidenceAmount('338')).toBe(338);
  for(const t of ['','338,591','-1','abc','1e3','338,59 EUR betaald'])expect(evidenceAmount(t)).toBeNull();
 });
 it('invoer: ongekoppeld vraagt bevestiging, referentie, document en bedrag; gekoppeld niet',()=>{
  const evidence={receiptMode:'ongekoppeld' as const,evidenceReference:'ontvangen 338,59',evidenceDocument:'factuur.pdf',evidenceAmount:338.59,confirmReceipt:true};
  expect(historicRebillSchema.safeParse({...base,...evidence}).success).toBe(true);
  for(const wrong of [{confirmReceipt:false},{evidenceReference:'  '},{evidenceDocument:'x'},{evidenceAmount:null},{evidenceAmount:338.591},{evidenceAmount:-1}])expect(historicRebillSchema.safeParse({...base,...evidence,...wrong}).success).toBe(false);
  expect(historicRebillSchema.safeParse({...base,receiptMode:'gekoppeld',evidenceReference:'',evidenceDocument:'',evidenceAmount:null,confirmReceipt:false}).success).toBe(true);
  expect(historicRebillSchema.safeParse({...base,receiptMode:'automatisch',evidenceReference:'',evidenceDocument:'',evidenceAmount:null,confirmReceipt:false}).success).toBe(false);
  expect(historicRebillSchema.safeParse(base).success).toBe(false);
 });
});
