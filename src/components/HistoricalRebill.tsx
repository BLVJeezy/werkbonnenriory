import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { euro } from '@/lib/billing';
import { historicChoices, linkHistoricalOrigin, applyHistoricalRebill } from '@/lib/historic-rebill.functions';
import { rebillPreview, receiptMode, evidenceAmount, type HistoricChoice } from '@/lib/historic-rebill';

function Picker({ kind, label, value, choose, initial = '' }: { kind: 'original'|'bank'|'customer'|'invoice'; label: string; value: HistoricChoice | null; choose: (v: HistoricChoice) => void; initial?: string }) {
  const fetch = useServerFn(historicChoices);
  const [text,setText]=useState(initial), [query,setQuery]=useState(initial), [offset,setOffset]=useState(0);
  const result=useQuery({ queryKey:['historic-choices',kind,query,offset], enabled:query.length>=2, queryFn:()=>fetch({data:{kind,query,offset}}) });
  return <fieldset className="min-w-0 space-y-2 rounded border p-3"><legend className="px-1 font-semibold">{label}</legend>
    <div className="flex gap-2"><Input aria-label={`Zoeken: ${label}`} value={text} placeholder={kind==='bank'?'Bedrag of bankmededeling':kind==='customer'?'Naam klant':'Factuurnummer'} onChange={e=>setText(e.target.value)} /><Button variant="outline" onClick={()=>{setQuery(text);setOffset(0);}}>Zoeken</Button></div>
    {value && <p className="break-words text-sm font-semibold">Gekozen: {value.label} {kind!=='customer'?`— ${euro(value.amount)} — ${value.date ?? ''}`:''} {value.vat ?? ''}<br/><span className="font-normal">{value.extra}</span></p>}
    {result.isFetching && <p>Zoeken…</p>}
    {result.isError && <div role="alert" className="text-destructive">{result.error.message} <Button variant="outline" onClick={()=>result.refetch()}>Opnieuw proberen</Button></div>}
    {result.data && !result.data.rows.length && <p>Geen resultaten.</p>}
    <div className="max-h-44 overflow-y-auto">{result.data?.rows.map(r=><Button key={r.id} variant="ghost" className="mb-1 h-auto w-full justify-start whitespace-normal text-left" onClick={()=>choose(r)}>{r.label} {kind!=='customer'?`— ${euro(r.amount)} — ${r.date ?? ''}`:''} {r.vat ?? ''}</Button>)}</div>
    <div className="flex gap-2">{offset>0&&<Button variant="outline" size="sm" onClick={()=>setOffset(0)}>Eerste pagina</Button>}{result.data?.next!==null&&result.data?.next!==undefined&&<Button variant="outline" size="sm" onClick={()=>setOffset(result.data!.next!)}>Volgende resultaten</Button>}</div>
  </fieldset>;
}

export function HistoricalRebill({ credit, onDone }: { credit: { id:string; number:string; total:number; kind:string; credit_for:string|null; credit_for_fin_invoice_id?:string|null; credit_origin_number?:string|null; contract_reference:string|null; status:string; pdf_sent_at:string|null; sent_at:string|null; peppol_sent_at?:string|null }; onDone:()=>void }) {
  const qc=useQueryClient();
  const [mode,setMode]=useState<'link'|'rebill'|null>(null);
  const [original,setOriginal]=useState<HistoricChoice|null>(null),[bank,setBank]=useState<HistoricChoice|null>(null),[replacement,setReplacement]=useState<HistoricChoice|null>(null),[surplus,setSurplus]=useState<HistoricChoice|null>(null),[source,setSource]=useState<HistoricChoice|null>(null),[target,setTarget]=useState<HistoricChoice|null>(null);
  const [confirmed,setConfirmed]=useState(false),[switchConfirmed,setSwitchConfirmed]=useState(false),[receiptConfirmed,setReceiptConfirmed]=useState(false);
  const [evidenceRef,setEvidenceRef]=useState(''),[evidenceDoc,setEvidenceDoc]=useState(''),[evidenceText,setEvidenceText]=useState('');
  const link=useServerFn(linkHistoricalOrigin), apply=useServerFn(applyHistoricalRebill);
  const mutation=useMutation({ mutationFn:async()=>{
    if (!original) throw new Error('Kies de oorspronkelijke factuur');
    if (mode==='link') return link({data:{credit:credit.id,original:original.id}});
    if (!bank||!replacement||!source||!target||!preview||!receipt) throw new Error('Vul alle keuzes in');
    return apply({data:{original:original.id,credit:credit.id,replacement:replacement.id,bank:bank.id,surplusInvoice:preview.surplus>0?surplus?.id??null:null,surplusAmount:preview.surplus,sourceCustomer:source.id,targetCustomer:target.id,confirmSwitch:switchConfirmed,key:`historic:${credit.id}:${bank.id}`,receiptMode:receipt,evidenceReference:receipt==='ongekoppeld'?evidenceRef:'',evidenceDocument:receipt==='ongekoppeld'?evidenceDoc:'',evidenceAmount:receipt==='ongekoppeld'?evidence:null,confirmReceipt:receipt==='ongekoppeld'&&receiptConfirmed}});
  },onSuccess:async()=>{ await Promise.all(['facturen','fin','bank-link-invoices','historic-choices','bank-invoices'].map(k=>qc.invalidateQueries({queryKey:[k]})));onDone();setMode(null); } });
  if (credit.kind!=='creditnota'||credit.credit_for||credit.status==='verzonden'||credit.sent_at||credit.pdf_sent_at||credit.peppol_sent_at) return null;
  let preview: ReturnType<typeof rebillPreview>|null=null, issue='';
  if(bank&&replacement){try{preview=rebillPreview(bank.amount,replacement.amount,surplus?Math.round((surplus.amount-surplus.paid)*100)/100:bank.amount);}catch(e){issue=(e as Error).message;}}
  // De weg volgt uit de vastgelegde koppeling van de gekozen ontvangst, niet uit een naam of notitie.
  let receipt:'gekoppeld'|'ongekoppeld'|null=null, receiptIssue='';
  if(bank&&original){try{receipt=receiptMode(bank,original);}catch(e){receiptIssue=(e as Error).message;}}
  const evidence=evidenceAmount(evidenceText);
  const evidenceReady=receipt!=='ongekoppeld'||(evidenceRef.trim().length>=3&&evidenceDoc.trim().length>=3&&evidence!==null&&bank!==null&&Math.round(evidence*100)===Math.round(bank.amount*100)&&receiptConfirmed);
  const reset=()=>{setConfirmed(false);setSwitchConfirmed(false);setReceiptConfirmed(false);mutation.reset();};
  const change=(setter:(v:HistoricChoice)=>void)=>(v:HistoricChoice)=>{setter(v);reset();};
  return <>
    <Button size="sm" variant="outline" onClick={()=>{reset();setMode('link');}}>{credit.credit_for_fin_invoice_id?'Oorspronkelijke factuur bekijken':'Oorspronkelijke factuur koppelen'}</Button>
    <Button size="sm" variant="outline" disabled={!credit.credit_for_fin_invoice_id} onClick={()=>{reset();setMode('rebill');}}>Historische herfacturatie</Button>
    <Dialog open={mode!==null} onOpenChange={v=>!v&&setMode(null)}><DialogContent className="max-h-[90dvh] w-[calc(100vw_-_1rem)] max-w-3xl overflow-y-auto">
      <DialogTitle>{mode==='link'?'Oorspronkelijke factuur koppelen':'Historische herfacturatie'}</DialogTitle>
      <DialogDescription>Creditnota {credit.number}: {euro(credit.total)}. Nummer, bedrag en btw blijven ongewijzigd. Er wordt niets verstuurd.</DialogDescription>
      {credit.contract_reference&&<p className="break-words text-sm">Ingevoerde referentie: {credit.contract_reference}</p>}
      <Picker kind="original" label="Oorspronkelijke Simpla-factuur" value={original} choose={change(setOriginal)} initial={credit.credit_origin_number??''}/>
      {mode==='rebill'&&<><p className="text-sm">Kies de echte reeds geboekte ontvangst die bij deze oorspronkelijke factuur hoort. Alleen de toewijzing verandert; dezelfde bankboeking blijft behouden.</p>
        <Picker kind="bank" label="Bestaande bankontvangst" value={bank} choose={change(setBank)}/>
        <Picker kind="customer" label="Klantfiche oorspronkelijke factuur" value={source} choose={change(setSource)}/>
        <Picker kind="customer" label="Klantfiche vervangfactuur" value={target} choose={change(setTarget)}/>
        <Picker kind="invoice" label="Onverzonden vervangfactuur" value={replacement} choose={change(setReplacement)}/>
        {preview&&preview.surplus>0&&<Picker kind="invoice" label="Open factuur voor het saldo" value={surplus} choose={change(setSurplus)}/>}
        {issue&&<p role="alert" className="text-destructive">{issue}</p>}
        {receiptIssue&&<p role="alert" className="text-destructive">{receiptIssue}</p>}
        {receipt==='gekoppeld'&&<p className="text-sm">Deze ontvangst staat al op de oorspronkelijke factuur {original?.number}.</p>}
        {receipt==='ongekoppeld'&&bank&&original&&<fieldset className="min-w-0 space-y-2 rounded border p-3"><legend className="px-1 font-semibold">Ontvangst zonder factuurkoppeling</legend>
          <p className="text-sm">Deze ontvangst van {euro(bank.amount)} is geboekt maar aan geen factuur gekoppeld, en factuur {original.number} staat nog volledig open. De oude factuur wordt gesloten door de creditnota; de ontvangst wordt één keer verdeeld over de vervangfactuur en het saldo. Er komt geen nieuwe bankboeking.</p>
          <label className="block text-sm">Bewijsreferentie (wat het document over deze ontvangst vermeldt)<Input aria-label="Bewijsreferentie" value={evidenceRef} maxLength={300} onChange={e=>{setEvidenceRef(e.target.value);reset();}}/></label>
          <label className="block text-sm">Bewijsdocument (naam of vindplaats)<Input aria-label="Bewijsdocument" value={evidenceDoc} maxLength={300} onChange={e=>{setEvidenceDoc(e.target.value);reset();}}/></label>
          <label className="block text-sm">Ontvangen bedrag volgens dat document<Input aria-label="Ontvangen bedrag volgens het document" inputMode="decimal" value={evidenceText} placeholder="0,00" onChange={e=>{setEvidenceText(e.target.value);reset();}}/></label>
          {evidenceText.trim()!==''&&(evidence===null?<p role="alert" className="text-destructive">Vul een bedrag met maximaal twee decimalen in.</p>:Math.round(evidence*100)!==Math.round(bank.amount*100)&&<p role="alert" className="text-destructive">Het bedrag op het document ({euro(evidence)}) is niet het bedrag van de gekozen ontvangst ({euro(bank.amount)}).</p>)}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={receiptConfirmed} onChange={e=>setReceiptConfirmed(e.target.checked)}/>Ik bevestig dat deze geboekte ontvangst van {euro(bank.amount)} op {bank.date} de betaling was van factuur {original.number}, zoals het vermelde document aantoont.</label>
        </fieldset>}
        {preview&&<div className="space-y-1 rounded bg-muted p-3 text-sm"><p>Ontvangst: {euro(bank!.amount)} — {bank!.date} — {bank!.extra}</p><p>Oude factuur {original?.number}: {original?euro(original.amount):'niet gekozen'} + creditnota {credit.number}: {euro(credit.total)} worden verrekend.</p><p>Vervangfactuur {replacement!.number}: {euro(preview.replacementPaid)} wordt werkelijk betaald.</p><p>Resterend ontvangstbedrag: {euro(preview.surplus)} {surplus&&`→ factuur ${surplus.number}; daarna nog ${euro(preview.targetOpen)} open.`}</p><p>Klant: {source?.label} {source?.vat} → {target?.label} {target?.vat}</p></div>}
        {source&&target&&source.id!==target.id&&<label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={switchConfirmed} onChange={e=>setSwitchConfirmed(e.target.checked)}/>Ik bevestig de klantwissel: de ontvangst van {source.label} ({source.vat??'privé'}) wordt toegewezen aan {target.label} ({target.vat??'privé'}) voor bovenstaande facturen en bedragen.</label>}
      </>}
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Ik heb de oorspronkelijke factuur, klant{mode==='rebill'?'fiches, bankontvangst, doelen en alle bedragen':' en het creditbedrag'} gecontroleerd en bevestig deze keuze.</label>
      {mutation.isError&&<p role="alert" className="break-words text-destructive">{mutation.error.message}</p>}
      <div className="flex flex-wrap gap-2"><Button disabled={!confirmed||!original||mutation.isPending||(mode==='rebill'&&(!preview||!bank||!replacement||!source||!target||(preview.surplus>0&&!surplus)||(source.id!==target.id&&!switchConfirmed)||!receipt||!evidenceReady))} onClick={()=>mutation.mutate()}>{mutation.isPending?'Opslaan…':mode==='link'?'Koppeling opslaan':'Ontvangst herverdelen en afletteren'}</Button><Button variant="outline" onClick={()=>setMode(null)}>Annuleren</Button></div>
    </DialogContent></Dialog>
  </>;
}
