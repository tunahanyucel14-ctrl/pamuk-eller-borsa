"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import ExcelJS from "exceljs-hardened/dist/exceljs.min.js";
import { FileUp, FileSpreadsheet, FileImage, ShieldCheck, AlertTriangle, CheckCircle2, ArrowRight, RotateCcw } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { useAile } from "../../../lib/aile-baglami";
import { tl } from "../../../lib/finans";
import type { Bakiye, Kategori } from "../../../lib/tipler";
import { kart, girdi, dugme, etiket, baslik } from "../../../lib/ui";

type MapKey="date"|"description"|"amount"|"kind";
type ParsedRow={cells:string[];line:number};
type ReadyRow={fingerprint:string;account_id:string;category_id:string|null;kind:"gelir"|"gider";amount:number;tx_date:string;description:string;line:number};
type StatementMeta={bankName:string|null;accountType?:"kredi_karti"|"vadesiz"|"vadeli"|"katilim"|"bilinmiyor";detectedColumns?:{date:string|null;description:string|null;debit:string|null;credit:string|null;amount:string|null;balance:string|null;value_date:string|null};currency:string|null;periodStart:string|null;periodEnd:string|null;statementIncome:number|null;statementExpense:number|null;skippedRows:number;extractedIncome:number;extractedExpense:number;atLimit?:boolean;engine?:string;layout?:string;notes?:string[];directionVerified?:number;skippedPayments?:number;minPayment?:number|null;dueDate?:string|null;cardDebt?:number|null};
const normalize=(s:string)=>s.toLocaleLowerCase("tr-TR").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/ı/g,"i").replace(/[^a-z0-9]+/g," ").trim();
function parseCsv(text:string):string[][]{
 const first=text.split(/\r?\n/,1)[0]||"";
 const counts=[",",";","\t"].map(d=>({d,n:first.split(d).length-1}));
 const delimiter=counts.sort((a,b)=>b.n-a.n)[0]?.d||",";
 const rows:string[][]=[];let row:string[]=[];let cell="";let quoted=false;
 for(let i=0;i<text.length;i++){const ch=text[i];
  if(ch==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
  else if(ch===delimiter&&!quoted){row.push(cell.trim());cell="";}
  else if((ch==="\n"||ch==="\r")&&!quoted){if(ch==="\r"&&text[i+1]==="\n")i++;row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);row=[];cell="";}
  else cell+=ch;
 }
 row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);
 return rows;
}
function parseAmount(raw:string):{amount:number;kind:"gelir"|"gider";signed:boolean}|null{
 let s=raw.replace(/[₺$€£\s]/g,"").replace(/TRY|TL/gi,"").replace(/\u00a0/g,"");
 const negative=/^\(.*\)$/.test(s)||s.startsWith("-")||s.endsWith("-");
 s=s.replace(/[()]/g,"").replace(/^-|-$/g,"");
 if(s.includes(",")&&s.includes(".")){if(s.lastIndexOf(",")>s.lastIndexOf("."))s=s.replace(/\./g,"").replace(",",".");else s=s.replace(/,/g,"");}
 else if(s.includes(","))s=s.replace(",",".");
 const value=Number(s);
 if(!Number.isFinite(value)||value===0)return null;
 return {amount:Math.abs(value),kind:negative?"gider":"gelir",signed:negative||/\+/.test(raw)};
}
function parseDate(raw:string):string|null{
 const s=raw.trim();let iso:string|null=null;
 let m=s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
 if(m){const d=m[1].padStart(2,"0"),mo=m[2].padStart(2,"0");iso=m[3]+"-"+mo+"-"+d;}
 m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
 if(!iso&&m)iso=m[1]+"-"+m[2].padStart(2,"0")+"-"+m[3].padStart(2,"0");
 if(!iso){const excel=Number(s);if(Number.isFinite(excel)&&excel>20000&&excel<80000){const d=new Date(Date.UTC(1899,11,30)+excel*86400000);iso=d.toISOString().slice(0,10);}}
 if(!iso)return null;
 const check=new Date(iso+"T00:00:00Z");
 return Number.isFinite(check.getTime())&&check.toISOString().slice(0,10)===iso?iso:null;
}
function inferType(raw:string):"gelir"|"gider"|null{
 const s=normalize(raw);
 if(/borc|debit|gider|odeme|harcama|withdraw|outgoing/.test(s))return "gider";
 if(/alacak|credit|gelir|yatirma|deposit|incoming|iade/.test(s))return "gelir";
 return null;
}
function autoColumn(headers:string[],kind:MapKey):number{
 const patterns:Record<MapKey,RegExp[]>={date:[/tarih/,/date/,/islem tarihi/,/valör/,/value date/],description:[/aciklama/,/description/,/islem adi/,/detay/,/merchant/,/islem/],amount:[/tutar/,/amount/,/islem tutari/,/net tutar/,/bakiye hareketi/],kind:[/islem turu/,/tur/,/type/,/borc alacak/,/debit credit/,/islem tipi/]};
 return headers.findIndex(h=>patterns[kind].some(p=>p.test(normalize(h))));
}

function para(amount:number,currency:string){try{return new Intl.NumberFormat("tr-TR",{style:"currency",currency,maximumFractionDigits:2}).format(amount);}catch{return amount.toLocaleString("tr-TR",{maximumFractionDigits:2})+" "+currency;}}

const CATEGORY_RULES:{description:RegExp;category:RegExp}[]=[
 {description:/migros|bim|a101|sok market|carrefour|macrocenter|market|manav|kasap|firin|grocery/,category:/market|gida|yiyecek|icecek/},
 {description:/restaurant|restoran|lokanta|cafe|kafe|kahve|starbucks|yemeksepeti|getir yemek|komagene|dominos|burger|mcdonald|pide|kebap/,category:/yemek|restoran|disarida|yiyecek|icecek/},
 {description:/shell|opet|petrol ofisi|bp |totalenergies|akaryakit|benzin|motorin|mazot|otopark|taksi|uber|marti|hgs|otoyol|metro|otobus|dolmus/,category:/ulasim|arac|akaryakit|yakit|benzin/},
 {description:/elektrik|dogalgaz|igdas|enerjisa|baskent edas|su faturasi|iski|internet faturasi|turk telekom|turkcell|vodafone|superonline/,category:/fatura|abonelik|iletisim|internet|elektrik|su|dogalgaz/},
 {description:/eczane|hastane|klinik|doktor|medikal|optik|laboratuvar/,category:/saglik|eczane|medikal/},
 {description:/netflix|spotify|youtube premium|disney|amazon prime|exxen|gain|blutv|mubi|apple music/,category:/abonelik|eglence|dijital|uyelik/},
 {description:/lc waikiki|lcw|defacto|zara|hm |mavi jeans|kiyafet|giyim|ayakkabi|flo |boyner/,category:/giyim|alisveris|kiyafet/},
 {description:/amazon|hepsiburada|trendyol|n11|pazarama|ciceksepeti|aliexpress/,category:/alisveris|online|e ticaret/},
 {description:/kira|emlak|gayrimenkul/,category:/kira|konut|ev/},
 {description:/okul|universite|kitap|kirtasiye|kurs|udemy|egitim/,category:/egitim|kitap|kirtasiye/},
 {description:/sigorta|anadolu hayat|allianz|axa|mapfre/,category:/sigorta|finans/},
 {description:/veteriner|petshop|mama|pet shop/,category:/evcil|hayvan/}
];
function suggestCategory(description:string,kind:"gelir"|"gider",categories:Kategori[]):string|null{
 const text=normalize(description);
 const direct=categories.find(c=>c.kind===kind&&text.includes(normalize(c.name))&&normalize(c.name).length>2);
 if(direct)return direct.id;
 for(const rule of CATEGORY_RULES){
  if(!rule.description.test(text))continue;
  const match=categories.find(c=>c.kind===kind&&rule.category.test(normalize(c.name)));
  if(match)return match.id;
 }
 return null;
}
async function parseExcel(file:File):Promise<string[][]>{
 const workbook=new ExcelJS.Workbook();
 await workbook.xlsx.load(await file.arrayBuffer(),{maxEntryUncompressedSize:16*1024*1024,maxTotalUncompressedSize:64*1024*1024,maxMergeCells:20000,maxDataValidationCells:50000,maxDefinedNameCells:20000,maxRows:2000,maxCols:40});
 const sheet=workbook.worksheets[0];
 if(!sheet)return [];
 const parsed:string[][]=[];
 sheet.eachRow({includeEmpty:false},(row:any)=>{
  const cells:string[]=[];
  for(let i=1;i<=sheet.columnCount;i++){
   const cell=row.getCell(i);const value=cell.value;
   if(value instanceof Date)cells.push(value.toISOString().slice(0,10));
   else if(value&&typeof value==="object"&&"result" in value)cells.push(String((value as {result?:unknown}).result??""));
   else cells.push((cell.text||String(value??"")).trim());
  }
  if(cells.some(x=>x!==""))parsed.push(cells);
 });
 return parsed;
}

const noColumn="__none__";

export default function AktarimPage(){
 const {aileId,yazabilir}=useAile();
 const [accounts,setAccounts]=useState<Bakiye[]>([]);
 const [categories,setCategories]=useState<Kategori[]>([]);
 const [accountId,setAccountId]=useState("");
 const [fileName,setFileName]=useState("");
 const [headers,setHeaders]=useState<string[]>([]);
 const [rows,setRows]=useState<ParsedRow[]>([]);
 const [categoryOverrides,setCategoryOverrides]=useState<Record<number,string>>({});
 const [mapping,setMapping]=useState<Record<MapKey,string>>({date:"",description:"",amount:"",kind:noColumn});
 const [defaultKind,setDefaultKind]=useState<"gelir"|"gider">("gider");
 const [error,setError]=useState("");
 const [message,setMessage]=useState("");
 const [busy,setBusy]=useState(false);
 const [ocrBusy,setOcrBusy]=useState(false);
 const [result,setResult]=useState<{inserted:number;duplicates:number;checked:number}|null>(null);
 const [statementMeta,setStatementMeta]=useState<StatementMeta|null>(null);
 const [pdfPassword,setPdfPassword]=useState("");
 const [needPassword,setNeedPassword]=useState<File|null>(null);
 const [aiOffer,setAiOffer]=useState<File|null>(null);
 const [showAllPreview,setShowAllPreview]=useState(false);
 const [acknowledgeReconciliation,setAcknowledgeReconciliation]=useState(false);
 const [allowAnonymousSample,setAllowAnonymousSample]=useState(false);

 const load=useCallback(async()=>{
  const [a,c]=await Promise.all([
   supabase.from("account_balances").select("*").eq("family_id",aileId).order("name"),
   supabase.from("categories").select("*").eq("family_id",aileId).order("name")
  ]);
  if(a.error||c.error){setError(a.error?.message||c.error?.message||"Hesaplar yüklenemedi.");return;}
  const aa=(a.data||[]) as Bakiye[];setAccounts(aa);setCategories((c.data||[]) as Kategori[]);setAccountId(x=>x||aa[0]?.account_id||"");
 },[aileId]);
 useEffect(()=>{void load();},[load]);

 function statementMime(file:File):string{
  const type=file.type.toLowerCase();
  if(type==="application/pdf"||type==="application/x-pdf"||(type==="application/octet-stream"&&/\.pdf$/i.test(file.name)))return "application/pdf";
  if(["image/jpeg","image/png","image/webp"].includes(type))return type;
  if(!type){
   if(/\.pdf$/i.test(file.name))return "application/pdf";
   if(/\.jpe?g$/i.test(file.name))return "image/jpeg";
   if(/\.png$/i.test(file.name))return "image/png";
   if(/\.webp$/i.test(file.name))return "image/webp";
  }
  return "";
 }

 function resetStatementState(){
  setError("");setMessage("");setResult(null);setStatementMeta(null);setShowAllPreview(false);setAcknowledgeReconciliation(false);setFileName("");setHeaders([]);setRows([]);setCategoryOverrides({});setNeedPassword(null);setAiOffer(null);
 }

 async function statementFilesSelected(files?:FileList|null){
  resetStatementState();
  const selected=Array.from(files||[]);
  if(!selected.length)return;
  if(ocrBusy)return;
  if(selected.length>5){setError("En fazla 5 dosya yükleyebilirsin.");return;}
  if(selected.some(file=>file.size>6*1024*1024)){setError("Her dosya en fazla 6 MB olabilir.");return;}
  if(selected.reduce((total,file)=>total+file.size,0)>12*1024*1024){setError("Seçilen dosyaların toplamı en fazla 12 MB olabilir.");return;}
  if(selected.some(file=>!statementMime(file))){setError("PDF, JPG, PNG veya WEBP dosyaları destekleniyor.");return;}
  const pdfCount=selected.filter(file=>statementMime(file)==="application/pdf").length;
  if(pdfCount>1||(pdfCount&&selected.length>1)){setError("PDF dosyasını tek başına seç. Birden fazla ekran görüntüsünü birlikte yükleyebilirsin.");return;}
  // PDF: önce yapay zekasız yerel okuma. Görseller yalnızca yapay zekâ ile okunabilir.
  await runStatement(selected,pdfCount===1?"local":"ai","");
 }

 async function runStatement(selected:File[],engine:"local"|"ai",password:string){
  if(ocrBusy)return;
  setError("");setMessage("");setNeedPassword(null);setAiOffer(null);
  setOcrBusy(true);
  const uploaded:{path:string;mimeType:string}[]=[];
  try{
   const {data:sessionData,error:sessionError}=await supabase.auth.getSession();
   if(sessionError||!sessionData.session?.access_token)throw new Error("Oturumun doğrulanamadı. Yeniden giriş yap.");
   for(const file of selected){
    const safeName=file.name.replace(/[^A-Za-z0-9._-]/g,"-").slice(-100)||(file.type==="application/pdf"?"ekstre.pdf":"ekstre.png");
    const path=sessionData.session.user.id+"/"+Date.now()+"-"+crypto.randomUUID().slice(0,8)+"-"+safeName;
    const mimeType=statementMime(file);
    const {error:uploadError}=await supabase.storage.from("receipts").upload(path,file,{contentType:mimeType,upsert:false});
    if(uploadError)throw new Error("Dosya güvenli alana yüklenemedi: "+uploadError.message);
    uploaded.push({path,mimeType});
   }
   const endpoint=engine==="local"?"/api/statement-local":"/api/statement";
   const body=engine==="local"?{files:uploaded,password:password||undefined}:{files:uploaded};
   const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+sessionData.session.access_token},body:JSON.stringify(body)});
   const data=await response.json().catch(()=>({}));
   if(!response.ok){
    if(engine==="local"&&(data.code==="PDF_PASSWORD"||data.code==="PDF_PASSWORD_WRONG"))setNeedPassword(selected[0]);
    if(engine==="local"&&(data.code==="NO_TEXT"||data.code==="NO_ROWS"))setAiOffer(selected[0]);
    throw new Error(data.error||"Dosyadan ekstre okunamadı.");
   }
   const extracted=Array.isArray(data.rows)?data.rows as {date:string;description:string;amount:number;type:"gelir"|"gider"}[]:[];
   if(data.metadata&&typeof data.metadata==="object")setStatementMeta(data.metadata as StatementMeta);
   if(!extracted.length)throw new Error("Dosyada aktarılabilir işlem bulunamadı.");
   setFileName(selected.length===1?selected[0].name:selected.length+" görselden okunan banka ekstresi");
   setHeaders(["İşlem tarihi","Açıklama","Tutar","İşlem türü"]);
   setRows(extracted.map((r,i)=>({line:i+2,cells:[r.date,r.description,String(r.amount),r.type]})));
   setMapping({date:"0",description:"1",amount:"2",kind:"3"});
   setCategoryOverrides({});
   setPdfPassword("");
   setMessage(extracted.length+" işlem "+(engine==="local"?"yapay zekâ kullanılmadan, yerel kurallarla":"yapay zekâ ile")+" okundu. Aktarmadan önce satırları kontrol et.");
  }catch(e){setError(e instanceof Error?e.message:"Ekstre işlenirken hata oluştu.");}
  finally{
   if(uploaded.length){const {error:cleanupError}=await supabase.storage.from("receipts").remove(uploaded.map(file=>file.path));if(cleanupError)console.warn("Geçici ekstre dosyaları temizlenemedi:",cleanupError.message);}
   setOcrBusy(false);
  }
 }

 async function fileSelected(file?:File){
  setError("");setMessage("");setResult(null);setStatementMeta(null);setShowAllPreview(false);setHeaders([]);setRows([]);setCategoryOverrides({});
  if(!file)return;
  if(file.size>8*1024*1024){setError("Dosya en fazla 8 MB olabilir.");return;}
  const isExcel=/\.xlsx$/i.test(file.name);
  const isCsv=/\.csv$/i.test(file.name)||["text/csv","text/plain"].includes(file.type);
  if(!isExcel&&!isCsv){setError("Bu alanda CSV veya Excel (.xlsx) dosyası kullan. PDF ve banka ekstresi görsellerini aşağıdaki ayrı alandan yükleyebilirsin.");return;}
  let parsed:string[][];
  try{parsed=isExcel?await parseExcel(file):parseCsv((await file.text()).replace(/^\uFEFF/,""));}
  catch{setError("Dosya okunamadı. Excel dosyasının bozuk olmadığını ve ilk sayfada sütun başlıkları bulunduğunu kontrol et.");return;}
  if(parsed.length<2){setError("Dosyada başlık ve en az bir işlem satırı bulunmalı.");return;}
  const hs=parsed[0].map((x,i)=>x||("Sütun "+(i+1)));
  setFileName(file.name);setHeaders(hs);setRows(parsed.slice(1).map((cells,i)=>({cells,line:i+2})));
  setMapping({date:String(autoColumn(hs,"date")>=0?autoColumn(hs,"date"):""),description:String(autoColumn(hs,"description")>=0?autoColumn(hs,"description"):""),amount:String(autoColumn(hs,"amount")>=0?autoColumn(hs,"amount"):""),kind:autoColumn(hs,"kind")>=0?String(autoColumn(hs,"kind")):noColumn});
 }
 const ready=useMemo(()=>{
  if(!rows.length||mapping.date===""||mapping.amount==="")return [] as ReadyRow[];
  const result:ReadyRow[]=[];
  for(const r of rows){
   const date=parseDate(r.cells[Number(mapping.date)]||"");
   const amount=parseAmount(r.cells[Number(mapping.amount)]||"");
   if(!date||!amount)continue;
   const typeText=mapping.kind!==noColumn?(r.cells[Number(mapping.kind)]||""):"";
   const kind=inferType(typeText)||((mapping.kind===noColumn&&!amount.signed)?defaultKind:amount.kind);
   const description=mapping.description!==""?(r.cells[Number(mapping.description)]||"").trim().slice(0,500):"Banka ekstresi · Satır "+r.line;
   const categoryId=suggestCategory(description,kind,categories);
   result.push({fingerprint:"",account_id:accountId,category_id:categoryId,kind,amount:Math.round(amount.amount*100)/100,tx_date:date,description,line:r.line});
  }
  return result;
 },[rows,mapping,defaultKind,accountId,categories]);
 const finalRows=useMemo(()=>ready.map(row=>({...row,category_id:categoryOverrides[row.line]??row.category_id})),[ready,categoryOverrides]);
 const invalidCount=rows.length-ready.length;
 const preview=showAllPreview?finalRows:finalRows.slice(0,40);
 const selectedAccount=accounts.find(a=>a.account_id===accountId);
 const normalizeCurrency=(value:string)=>{const code=value.trim().toUpperCase();return code==="TL"||code==="₺"?"TRY":code;};
 const currencyMismatch=Boolean(statementMeta?.currency&&selectedAccount?.currency&&normalizeCurrency(statementMeta.currency)!==normalizeCurrency(selectedAccount.currency));
 const totalsMismatch=Boolean(statementMeta&&((statementMeta.statementIncome!==null&&Math.abs(statementMeta.statementIncome-statementMeta.extractedIncome)>0.02)||(statementMeta.statementExpense!==null&&Math.abs(statementMeta.statementExpense-statementMeta.extractedExpense)>0.02)));
 const statementDiagnostics=useMemo(()=>{
  if(!statementMeta)return null;
  const inPeriod=finalRows.filter(row=>(!statementMeta.periodStart||row.tx_date>=statementMeta.periodStart)&&(!statementMeta.periodEnd||row.tx_date<=statementMeta.periodEnd));
  const outsidePeriod=finalRows.length-inPeriod.length;
  const signatures=new Map<string,number>();
  for(const row of finalRows){const key=[row.tx_date,row.kind,row.amount.toFixed(2),normalize(row.description)].join("|");signatures.set(key,(signatures.get(key)||0)+1);}
  const repeatedRows=Array.from(signatures.values()).reduce((sum,count)=>sum+Math.max(0,count-1),0);
  const skippedRatio=statementMeta.skippedRows/Math.max(1,statementMeta.skippedRows+finalRows.length);
  const score=Math.max(0,Math.min(100,Math.round(100-skippedRatio*40-(totalsMismatch?20:0)-(outsidePeriod?Math.min(20,outsidePeriod*5):0)-(repeatedRows?Math.min(15,repeatedRows*5):0)-(statementMeta.atLimit?15:0))));
  const warnings:string[]=[];
  if(statementMeta.skippedRows)warnings.push(statementMeta.skippedRows+" satır biçim doğrulamasından geçmedi.");
  if(totalsMismatch)warnings.push("Ekstre toplamları ile okunan satır toplamları uyuşmuyor.");
  if(outsidePeriod)warnings.push(outsidePeriod+" işlem ekstre tarih aralığının dışında.");
  if(repeatedRows)warnings.push(repeatedRows+" satır başka bir işlemle tamamen aynı görünüyor; gerçek tekrar olup olmadığını kontrol et.");
  if(statementMeta.atLimit)warnings.push("Okuma 1.000 işlem sınırına ulaştı; ekstrede başka hareketler olabilir.");
  if(!statementMeta.periodStart||!statementMeta.periodEnd)warnings.push("Ekstre tarih aralığının tamamı belirlenemedi.");
  return {score,outsidePeriod,repeatedRows,warnings};
 },[statementMeta,finalRows,totalsMismatch]);
 const canImport=ready.length>0&&ready.length<=1000&&Boolean(accountId)&&!currencyMismatch&&(!totalsMismatch||acknowledgeReconciliation)&&yazabilir&&!busy;

 async function importRows(){
  if(busy)return;
  setError("");setMessage("");setResult(null);
  if(!canImport){setError("Aktarım için geçerli satır, hesap ve yazma yetkisi gerekli.");return;}
  setBusy(true);
  try{
   const payload=[];
   const occurrences=new Map<string,number>();
   for(const row of finalRows){
    const base=[row.account_id,row.tx_date,row.kind,row.amount.toFixed(2),normalize(row.description)].join("|");
    const occurrence=(occurrences.get(base)||0)+1;
    occurrences.set(base,occurrence);
    const material=[base,occurrence].join("|");
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(material));
    const fingerprint=Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,"0")).join("");
    payload.push({...row,fingerprint});
   }
   const {data,error}=await supabase.rpc("import_bank_statement",{p_family_id:aileId,p_rows:payload,p_source_file:fileName});
   if(error)throw new Error(error.message);
   const outcome=data as {inserted:number;duplicates:number;checked:number};
   setResult(outcome);setMessage("İçe aktarma tamamlandı. "+outcome.inserted+" yeni işlem eklendi.");
  }catch(e){setError(e instanceof Error?e.message:"İçe aktarma sırasında beklenmeyen bir hata oluştu.");}
  finally{setBusy(false);}
 }

 function downloadAnonymousSample(){
  if(!allowAnonymousSample||!finalRows.length)return;
  const amountBand=(value:number)=>{const n=Math.abs(value);return n<100?"0-99":n<500?"100-499":n<1000?"500-999":n<5000?"1000-4999":n<10000?"5000-9999":n<50000?"10000-49999":"50000+";};
  const sample=finalRows.slice(0,1000).map(row=>({
   month:/^\\d{4}-(0[1-9]|1[0-2])-\\d{2}$/.test(row.tx_date)?row.tx_date.slice(5,7):"unknown",
   kind:row.kind,
   amount_band:amountBand(row.amount),
   description_length:!row.description.trim()?"empty":row.description.length<=12?"1-12":row.description.length<=32?"13-32":row.description.length<=64?"33-64":"65+"
  }));
  const blob=new Blob([JSON.stringify({schema:"pamuk-eller-anon-test-v1",generatedAt:new Date().toISOString(),records:sample},null,2)],{type:"application/json"});
  const url=URL.createObjectURL(blob);const anchor=document.createElement("a");anchor.href=url;anchor.download="pamuk-eller-anonim-ekstre-test.json";anchor.click();URL.revokeObjectURL(url);
  setMessage("Anonim test örneği cihazında oluşturuldu. Sunucuya veya başka bir yere gönderilmedi.");
 }

 function reset(){setNeedPassword(null);setAiOffer(null);setPdfPassword("");setAllowAnonymousSample(false);setFileName("");setHeaders([]);setRows([]);setCategoryOverrides({});setResult(null);setStatementMeta(null);setShowAllPreview(false);setAcknowledgeReconciliation(false);setError("");setMessage("");}
 const setMap=(key:MapKey,value:string)=>setMapping(old=>({...old,[key]:value}));
 return <div className="mx-auto flex max-w-6xl flex-col gap-5">
  <header><p className="text-xs font-black uppercase tracking-[.2em] text-accent">Pamuk Eller · Veri aktarımı</p><h1 className={baslik}>Banka Ekstresi İçe Aktar</h1><p className="mt-2 max-w-3xl text-sm text-muted">Bankandan indirdiğin CSV, Excel veya PDF ekstresini yükle. PDF'ler yapay zekâ kullanılmadan, özel kurallarla okunur. Sütunları kontrol et, işlemleri ön izle ve tek seferde hesabına aktar. Banka şifresi veya kart bilgisi istemiyoruz.</p></header>
  {error&&<p role="alert" className="rounded-xl border border-down/30 bg-down/5 p-3 text-sm text-down">{error}</p>}
  {message&&<p role="status" className="rounded-xl border border-up/30 bg-up/5 p-3 text-sm text-up">{message}</p>}
  {!yazabilir&&<p className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">İzleyici rolü içe aktarma yapamaz.</p>}
  <section className={kart+" space-y-4"}>
   <div className="flex items-center gap-3"><span className="rounded-xl bg-accent/10 p-3 text-accent"><FileUp size={22}/></span><div><h2 className="font-bold">1. Banka ekstresi dosyanı seç</h2><p className="text-xs text-muted">Maksimum 8 MB · En fazla 1000 işlem · CSV veya XLSX</p></div></div>
   <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-line bg-inner/60 p-8 text-center transition hover:border-accent"><FileSpreadsheet size={30} className="text-accent"/><b>{fileName||"CSV veya Excel dosyasını seçmek için tıkla"}</b><span className="text-xs text-muted">İşlem tarihi, açıklama ve tutar sütunları bulunmalı. Excel dosyalarında ilk sayfa okunur.</span><input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" onChange={e=>void fileSelected(e.target.files?.[0])}/></label>
   <div className="rounded-2xl border border-line bg-inner/50 p-4">
    <div className="mb-3 flex items-center gap-3"><span className="rounded-xl bg-accent/10 p-2 text-accent"><FileImage size={20}/></span><div><h3 className="text-sm font-bold">Banka ekstresini PDF veya görselle aktar</h3><p className="text-xs text-muted">PDF tek dosya · En fazla 5 görsel · Her dosya 6 MB, toplam 12 MB</p></div></div>
    <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-accent/40 bg-card px-4 py-4 text-sm font-semibold transition hover:border-accent">{ocrBusy?"Ekstre okunuyor…":"PDF veya görsel seç"} <FileImage size={17}/><input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" multiple className="sr-only" disabled={ocrBusy||!yazabilir} onChange={e=>{void statementFilesSelected(e.target.files);e.currentTarget.value="";}}/></label>
    <p className="mt-2 text-[11px] leading-5 text-muted">PDF ekstreler yapay zekâ kullanılmadan, PDF içindeki metin ve tablo konumlarından okunur; kart ekstresindeki ödeme satırları transfer sayılıp aktarım dışı bırakılır. Ekran görüntüleri ve metni olmayan (taranmış) PDF'ler yalnızca yapay zekâ ile okunabilir. Aktarım öncesinde tüm satırları kontrol et.</p>
    {needPassword&&<div className="mt-3 flex flex-wrap items-end gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3"><div className="min-w-[200px] flex-1"><label className={etiket}>PDF şifresi</label><input type="password" autoComplete="off" maxLength={128} value={pdfPassword} onChange={e=>setPdfPassword(e.target.value)} className={girdi} placeholder="Bankanın ekstre için verdiği şifre"/></div><button type="button" disabled={ocrBusy||!pdfPassword} onClick={()=>void runStatement([needPassword],"local",pdfPassword)} className={dugme}>Şifreyle tekrar dene</button></div>}
    {aiOffer&&<div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-card p-3 text-xs"><span className="text-muted">Bu PDF yerel kurallarla okunamadı. İstersen yapay zekâ ile okumayı deneyebilirsin; dosya bu durumda yapay zekâ servisine gönderilir.</span><button type="button" disabled={ocrBusy} onClick={()=>void runStatement([aiOffer],"ai","")} className={dugme}>Yapay zekâ ile oku</button></div>}
   </div>
   <div className="rounded-xl bg-accent/5 p-3 text-xs leading-5 text-muted"><ShieldCheck size={15} className="mr-1 inline text-accent"/> Ekstre, kullanıcıya özel ve erişim kontrollü depolama alanına yüklenir; yalnızca oturum sahibinin dosyaya erişimi vardır. Aktarımda sadece onayladığın işlem alanları hesabına kaydedilir. Önce küçük bir CSV ile deneme yapmanı öneririz.</div>
  </section>
  {headers.length>0&&<section className={kart+" space-y-4"}>
   <div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold">2. Sütun eşleştirmesi</h2><p className="text-xs text-muted">{rows.length} satır okundu · sütunları kontrol et</p></div><button type="button" onClick={reset} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg"><RotateCcw size={14}/> Dosyayı değiştir</button></div>
   <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    {([{key:"date",label:"İşlem tarihi *"},{key:"description",label:"Açıklama"},{key:"amount",label:"Tutar *"},{key:"kind",label:"İşlem türü"}] as {key:MapKey;label:string}[]).map(item=><div key={item.key}><label className={etiket}>{item.label}</label><select className={girdi} value={mapping[item.key]} onChange={e=>setMap(item.key,e.target.value)}><option value={item.key==="kind"?noColumn:""}>{item.key==="kind"?"Otomatik / tutar işareti":"Sütun seç"}</option>{headers.map((h,i)=><option key={i} value={String(i)}>{h}</option>)}</select></div>)}
   </div>
   {mapping.kind===noColumn&&<div className="flex flex-wrap items-center gap-3 rounded-xl bg-inner p-3"><span className="text-xs text-muted">İşaretsiz tutarlar hangi tür sayılsın?</span><select className={girdi+" !w-auto"} value={defaultKind} onChange={e=>setDefaultKind(e.target.value as "gelir"|"gider")}><option value="gider">Gider</option><option value="gelir">Gelir</option></select><span className="text-[11px] text-muted">Eksi tutar gider, artı tutar gelir kabul edilir.</span></div>}
   <div className="grid gap-3 sm:grid-cols-2"><div><label className={etiket}>İşlemlerin ekleneceği hesap</label><select className={girdi} value={accountId} onChange={e=>setAccountId(e.target.value)}><option value="">Hesap seç</option>{accounts.map(a=><option key={a.account_id} value={a.account_id}>{a.name} · {a.currency}</option>)}</select></div><div className="flex items-end text-xs text-muted">Kategori, Türkçe banka/işyeri anahtar kelimeleriyle önerilir. Her satırın kategorisini aktarım öncesinde değiştirebilirsin.</div></div>
   <div className="flex flex-wrap gap-2 text-xs"><span className="rounded-full bg-up/10 px-3 py-1 font-semibold text-up">{ready.length} aktarılabilir</span><span className="rounded-full bg-amber-500/10 px-3 py-1 font-semibold text-amber-600">{invalidCount} geçersiz / atlanacak</span><span className="rounded-full bg-inner px-3 py-1 text-muted">Önizleme: {Math.min(ready.length,40)} satır</span></div>
   {statementMeta&&<div className="rounded-xl border border-line bg-inner/60 p-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-muted">Ekstre tanıma özeti</p><h3 className="mt-1 text-base font-bold">{statementMeta.bankName||"Banka otomatik tanımlanamadı"}</h3><p className="text-xs text-muted">{statementMeta.periodStart||statementMeta.periodEnd?[statementMeta.periodStart,statementMeta.periodEnd].filter(Boolean).join(" – "):"Ekstre dönemi belirlenemedi"}{statementMeta.currency?" · "+statementMeta.currency:""}</p><p className="mt-1 text-xs font-semibold text-accent">Hesap türü: {({kredi_karti:"Kredi kartı",vadesiz:"Vadesiz hesap",vadeli:"Vadeli hesap",katilim:"Katılım hesabı",bilinmiyor:"Belirlenemedi"} as Record<string,string>)[statementMeta.accountType||"bilinmiyor"]}</p></div><span className="rounded-full bg-up/10 px-3 py-1 text-xs font-semibold text-up">{ready.length} doğrulanabilir işlem</span></div>
   {statementMeta.engine==="local-rules"&&<p className="mt-2 text-[11px] font-semibold text-accent"><ShieldCheck size={13} className="mr-1 inline"/> Yapay zekâ kullanılmadan, yerel kurallarla okundu{statementMeta.layout==="headerless"?" (başlıksız düzen)":""}.</p>}
   {statementMeta.notes&&statementMeta.notes.length>0&&<ul className="mt-2 space-y-1 text-xs text-muted">{statementMeta.notes.map((note,i)=><li key={i}>• {note}</li>)}</ul>}
   {statementMeta.accountType==="kredi_karti"&&(statementMeta.dueDate||statementMeta.minPayment!=null||statementMeta.cardDebt!=null)&&<div className="mt-3 grid gap-2 text-xs sm:grid-cols-3">{statementMeta.cardDebt!=null&&<div className="rounded-lg bg-card p-2"><span className="text-muted">Dönem borcu</span><b className="block">{para(statementMeta.cardDebt,statementMeta.currency||"TRY")}</b></div>}{statementMeta.minPayment!=null&&<div className="rounded-lg bg-card p-2"><span className="text-muted">Asgari ödeme</span><b className="block">{para(statementMeta.minPayment,statementMeta.currency||"TRY")}</b></div>}{statementMeta.dueDate&&<div className="rounded-lg bg-card p-2"><span className="text-muted">Son ödeme tarihi</span><b className="block">{statementMeta.dueDate}</b></div>}</div>}
    {statementMeta.detectedColumns&&<div className="mt-3 rounded-lg border border-line bg-card p-3"><p className="text-xs font-bold">Ekstre sütun yapısı</p><div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">{([["İşlem tarihi",statementMeta.detectedColumns.date],["Açıklama",statementMeta.detectedColumns.description],["Borç",statementMeta.detectedColumns.debit],["Alacak",statementMeta.detectedColumns.credit],["Tutar",statementMeta.detectedColumns.amount],["Bakiye",statementMeta.detectedColumns.balance],["Valör",statementMeta.detectedColumns.value_date]] as [string,string|null][]).filter(([,value])=>value).map(([label,value])=><div key={label} className="rounded-md bg-inner p-2"><span className="block text-muted">{label}</span><b className="break-words">{value}</b></div>)}</div><p className="mt-2 text-[11px] text-muted">Sütun başlıkları belgeden otomatik algılanır. İşlem yönü ve tutarları aktarım öncesinde yine kontrol et.</p></div>}
    {statementDiagnostics&&<div className="mt-3 rounded-lg border border-line bg-card p-3">
     <div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-xs font-bold uppercase tracking-wide text-muted">Ekstre doğruluk merkezi</p><p className="mt-1 text-xs text-muted">Bu puan otomatik kontrollerin sonucudur; bankanın doğruladığı resmî bir doğruluk oranı değildir.</p></div><div className={"rounded-xl px-4 py-2 text-center "+(statementDiagnostics.score>=85?"bg-up/10 text-up":statementDiagnostics.score>=65?"bg-amber-500/10 text-amber-600":"bg-down/10 text-down")}><b className="block text-2xl">{statementDiagnostics.score}/100</b><span className="text-[10px] font-semibold uppercase">{statementDiagnostics.score>=85?"İyi":statementDiagnostics.score>=65?"Kontrol gerekli":"Düşük güven"}</span></div></div>
     <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4"><div className="rounded-lg bg-inner p-2"><b className="block text-lg">{ready.length}</b><span className="text-[11px] text-muted">Okunan işlem</span></div><div className="rounded-lg bg-inner p-2"><b className="block text-lg">{statementMeta.skippedRows}</b><span className="text-[11px] text-muted">Geçersiz satır</span></div><div className="rounded-lg bg-inner p-2"><b className="block text-lg">{statementDiagnostics.outsidePeriod}</b><span className="text-[11px] text-muted">Dönem dışı</span></div><div className="rounded-lg bg-inner p-2"><b className="block text-lg">{statementDiagnostics.repeatedRows}</b><span className="text-[11px] text-muted">Olası tekrar</span></div></div>
     {statementDiagnostics.warnings.length>0?<ul className="mt-3 space-y-1.5 text-xs text-amber-600">{statementDiagnostics.warnings.map((warning,i)=><li key={i}><AlertTriangle size={13} className="mr-1 inline"/> {warning}</li>)}</ul>:<p className="mt-3 text-xs font-medium text-up"><CheckCircle2 size={13} className="mr-1 inline"/> Temel tutarlılık kontrollerinde uyarı bulunmadı.</p>}
     <div className="mt-4 rounded-lg border border-line p-3"><p className="text-sm font-semibold">Anonim test örneği oluştur</p><p className="mt-1 text-xs text-muted">Yalnızca ay, gelir/gider türü, geniş tutar aralığı ve açıklama uzunluğu dışa aktarılır. İşlem açıklaması, tam tarih, kesin tutar, banka ve hesap bilgisi eklenmez.</p><label className="mt-3 flex cursor-pointer items-start gap-2 text-xs"><input type="checkbox" checked={allowAnonymousSample} onChange={e=>setAllowAnonymousSample(e.target.checked)} className="mt-0.5"/> Bu verilerin anonim test dosyası olarak cihazıma indirilmesini onaylıyorum. Dosyayı paylaşmak benim tercihimdir.</label><button type="button" disabled={!allowAnonymousSample||!finalRows.length} onClick={downloadAnonymousSample} className={dugme+" mt-3 w-full sm:w-auto"}>Anonim test dosyasını oluştur</button><p className="mt-2 text-[11px] text-muted">Dosya yalnızca cihazında oluşturulur; otomatik olarak yüklenmez veya paylaşılmaz.</p></div>
    </div>}
    <div className="mt-3 grid gap-3 sm:grid-cols-2"><div className="rounded-lg bg-card p-3"><p className="text-xs text-muted">Okunan gelir / gider toplamı</p><p className="mt-1 text-sm font-bold text-up">{para(statementMeta.extractedIncome,statementMeta.currency||selectedAccount?.currency||"TRY")}</p><p className="text-sm font-bold text-down">{para(statementMeta.extractedExpense,statementMeta.currency||selectedAccount?.currency||"TRY")}</p></div><div className="rounded-lg bg-card p-3"><p className="text-xs text-muted">Ekstrede yazan toplam</p><p className="mt-1 text-sm font-bold text-up">{statementMeta.statementIncome===null?"Belirlenemedi":para(statementMeta.statementIncome,statementMeta.currency||"TRY")}</p><p className="text-sm font-bold text-down">{statementMeta.statementExpense===null?"Belirlenemedi":para(statementMeta.statementExpense,statementMeta.currency||"TRY")}</p></div></div>
    {statementMeta.skippedRows>0&&<p className="mt-3 text-xs text-amber-600"><AlertTriangle size={14} className="mr-1 inline"/> {statementMeta.skippedRows} satır doğrulamadan geçmedi ve aktarılmayacak.</p>}
    {statementMeta.atLimit&&<p role="alert" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-700"><AlertTriangle size={14} className="mr-1 inline"/> Okuma 1000 işlem sınırına ulaştı. Ekstrede daha fazla hareket varsa tümü alınmamış olabilir; eksiksiz aktarım için PDF’yi tarih aralıklarına bölerek yükle.</p>}
    {totalsMismatch&&<div role="alert" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-700"><p className="font-semibold">Ekstre toplamları ile okunan işlem satırları arasında fark var.</p><p className="mt-1">Eksik sayfa, okunamayan satır veya ekstre dışı ücretler olabilir. Satırları kontrol etmeden aktarım yapma.</p><label className="mt-3 flex cursor-pointer items-start gap-2 text-fg"><input type="checkbox" checked={acknowledgeReconciliation} onChange={e=>setAcknowledgeReconciliation(e.target.checked)} className="mt-0.5"/> Farkı kontrol ettim; bu haliyle aktarımı onaylıyorum.</label></div>}
   </div>}
   {currencyMismatch&&<p role="alert" className="rounded-lg border border-down/30 bg-down/5 p-3 text-xs text-down">Ekstre para birimi ({statementMeta?.currency}) seçili hesabın para birimiyle ({selectedAccount?.currency}) uyuşmuyor. Doğru para birimindeki hesabı seçmeden aktarım yapılamaz.</p>}
   {preview.length>0&&<div className="overflow-x-auto rounded-xl border border-line"><table className="w-full min-w-[650px] text-left text-xs"><thead className="bg-inner text-muted"><tr><th className="p-3">Tarih</th><th className="p-3">Açıklama</th><th className="p-3">Tür</th><th className="p-3 text-right">Tutar</th><th className="p-3">Kategori önerisi</th></tr></thead><tbody>{preview.map((r,i)=><tr key={r.line} className="border-t border-line"><td className="p-3 whitespace-nowrap">{r.tx_date}</td><td className="max-w-[240px] truncate p-3">{r.description}</td><td className={"p-3 font-semibold "+(r.kind==="gelir"?"text-up":"text-down")}>{r.kind==="gelir"?"Gelir":"Gider"}</td><td className="p-3 text-right font-semibold">{para(r.amount,accounts.find(a=>a.account_id===accountId)?.currency||"TRY")}</td><td className="p-2"><select aria-label={r.description+" kategori"} className="max-w-[170px] rounded-lg border border-line bg-inner px-2 py-1.5" value={r.category_id||""} onChange={e=>setCategoryOverrides(old=>({...old,[r.line]:e.target.value}))}><option value="">Kategorisiz</option>{categories.filter(c=>c.kind===r.kind).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></td></tr>)}</tbody></table></div>}{ready.length>40&&<button type="button" onClick={()=>setShowAllPreview(x=>!x)} className="rounded-lg border border-line px-3 py-2 text-xs font-semibold">{showAllPreview?"İlk 40 satırı göster":"Tüm "+ready.length+" işlemi incele"}</button>}
   {ready.length>40&&<p className="text-xs text-muted">Ekranda ilk 40 satır gösteriliyor; geçerli tüm {ready.length} satır aktarılacak.</p>}
   {ready.length>1000&&<p className="text-sm text-down">Tek seferde en fazla 1000 işlem aktarılabilir. Dosyanı daha küçük parçalara böl.</p>}{ready.length===0&&<p className="text-sm text-amber-600"><AlertTriangle size={15} className="mr-1 inline"/> Tarih ve tutar sütunlarını seçerek ön izlemeyi oluştur.</p>}
   <button type="button" disabled={!canImport||busy||Boolean(result)} onClick={()=>void importRows()} className={dugme+" w-full"}>{busy?"İşlemler güvenli şekilde aktarılıyor…":result?"Aktarım tamamlandı":"Onayla ve "+ready.length+" işlemi aktar"} <ArrowRight size={16} className="ml-1 inline"/></button>
   {result&&<div className="rounded-xl border border-up/20 bg-up/5 p-4"><CheckCircle2 size={18} className="mr-2 inline text-up"/><b>Aktarım özeti</b><div className="mt-2 grid grid-cols-3 gap-2 text-center text-xs"><div><b className="block text-lg">{result.inserted}</b>Yeni kayıt</div><div><b className="block text-lg">{result.duplicates}</b>Mükerrer</div><div><b className="block text-lg">{result.checked}</b>Kontrol edilen</div></div><p className="mt-3 text-xs text-muted">Aynı dosyayı tekrar aktardığında aynı satırlar ikinci kez eklenmez. İşlemler sayfasında kayıtları kontrol edebilirsin.</p></div>}
  </section>}
  <section className="rounded-2xl border border-line bg-inner/60 p-4"><h3 className="text-sm font-bold">Güvenli aktarım notları</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5 text-muted"><li>CSV ve XLSX dosyaları, PDF banka ekstreleri ve JPG, PNG, WEBP görselleri desteklenir. PDF tek başına yüklenir; birden fazla görsel birlikte seçilebilir. Excel dosyalarında ilk çalışma sayfası okunur; eski XLS biçimi desteklenmez.</li><li>Dosyadaki sütun eşleştirmesini ve tüm işlem satırlarını aktarım öncesi kontrol et. Hatalı eşleştirme gelir ve giderleri ters kaydedebilir. Ekstre toplamları uyuşmuyorsa aktarımı durdur.</li><li>Yalnızca gelir ve gider aktarılır; transfer kayıtları otomatik aktarılmaz.</li><li>Mevcut işlemlerin silinmez veya değiştirilmez. Mükerrer kontrolü aynı hesap, tarih, tutar, açıklama ve satır sırasına dayanır.</li><li>Bu özellik banka bağlantısı değildir; hesap hareketlerini senin indirdiğin dosyadan içe aktarır.</li></ul></section>
 </div>;
}

