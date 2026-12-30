export const restrictionLabels={minStay:"Minimum stay",maxStay:"Maximum stay",cta:"Closed to arrival",ctd:"Closed to departure",stopSell:"Stop sell"} as const;
export type RestrictionKind=keyof typeof restrictionLabels;
export type Restriction={id:string,kind:RestrictionKind,start:string,end:string,nights?:number,notes:string};
export const blockCategories=["Maintenance","Owner stay","Housekeeping","Renovation","Other"] as const;
export type Rule={id:string,name:string,start:string,end:string,kind:"discount"|"markup"|"fixed",value:number};
export type Property={id:string,name:string,area:string,company:string,bedrooms:number,mode:"manual"|"external",ical:string,exportToken?:string,basePrice?:number,currency?:string,locationUrl?:string,rules?:Rule[],restrictions?:Restriction[]};
export type PaymentStatus="unpaid"|"pending_verification"|"paid";
export type LedgerEntryType="booking_payment"|"manual_income"|"refund"|"forfeited_cancellation"|"expense"|"adjustment";
export type LedgerStatus="paid"|"pending_verification"|"refunded"|"cancelled_retained";
export type LedgerEntry={id:string,bookingId?:string,propertyId:string,propertyName:string,guestName:string,amount:number,currency:string,method:string,reference:string,status:LedgerStatus,type:LedgerEntryType,date:string,createdAt:string,confirmedAt?:string,updatedAt?:string,reasonCategory?:string,receiptImage?:string,notes?:string};
export type PaymentSettings={instapayLink:string,instapayHandle:string,bankName:string,accountHolder:string,iban:string,accountNumber:string,currency:string};
export const defaultPaymentSettings=():PaymentSettings=>({instapayLink:"https://ipn.eg/S/diviq-placeholder/instapay",instapayHandle:"diviq@instapay",bankName:"CIB Egypt (Commercial International Bank)",accountHolder:"DIVIQ Hospitality",iban:"EG00 0000 0000 0000 0000 0000 0000 0",accountNumber:"000000000000",currency:"EGP"});
export type Booking={id:string,property:string,guest:string,start:string,end:string,type:"direct"|"external"|"block",source:string,amount:string,notes:string,imported?:boolean,blockCategory?:string,guestPhone?:string,guestEmail?:string,guestIdNumber?:string,paymentStatus?:PaymentStatus,paymentReceipt?:string,paymentSubmittedAt?:string,paymentConfirmedAt?:string,paymentRef?:string,invoiceNumber?:string,regSignature?:string,regSignedAt?:string,regSignerName?:string,confirmationEmailSentAt?:string,paymentEmailSentAt?:string};
export type Status={lastAttempt:number,lastSuccess:number,error:string,count:number};
export type Data={properties:Property[],bookings:Booking[],revision:number,calendar?:Record<string,Status>,paymentSettings?:PaymentSettings,ledger?:LedgerEntry[]};
export const validDate=(s:unknown):s is string=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
export const addDays=(d:string,n:number)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
export const overlaps=(a:Booking,b:Booking)=>a.property===b.property&&a.start<b.end&&a.end>b.start;
export function nightlyPrice(p:Property,d:string){const base=p.basePrice??0;const rule=[...(p.rules||[])].reverse().find(r=>r.start<=d&&d<r.end);const amount=rule?rule.kind==="discount"?base*(1-rule.value/100):rule.kind==="markup"?base*(1+rule.value/100):rule.value:base;return {amount:Math.round(amount*100)/100,rule};}
export function validRestriction(r:Restriction){return Boolean(r&&typeof r.id==="string"&&r.id&&Object.hasOwn(restrictionLabels,r.kind)&&validDate(r.start)&&validDate(r.end)&&r.start<r.end&&typeof r.notes==="string"&&r.notes.length<=1000&&(!["minStay","maxStay"].includes(r.kind)||(Number.isInteger(r.nights)&&r.nights!>=1&&r.nights!<=3650)));}
export function restrictionError(p:Property,start:string,end:string):string{
 const nights=Math.round((Date.parse(end)-Date.parse(start))/86400000);
 for(const r of p.restrictions||[]){
 const arrival=r.start<=start&&start<r.end, departure=r.start<=end&&end<r.end, overlap=start<r.end&&end>r.start;
 if(r.kind==="stopSell"&&overlap)return "Stop sell applies to these dates.";
 if(r.kind==="cta"&&arrival)return "Arrival is closed on the selected check-in date.";
 if(r.kind==="ctd"&&departure)return "Departure is closed on the selected check-out date.";
 if(r.kind==="minStay"&&arrival&&nights<r.nights!)return "Minimum stay is "+r.nights+" nights for this arrival date.";
 if(r.kind==="maxStay"&&arrival&&nights>r.nights!)return "Maximum stay is "+r.nights+" nights for this arrival date.";
 }return "";
}
export const isStopSell=(p:Property,d:string)=>(p.restrictions||[]).some(r=>r.kind==="stopSell"&&r.start<=d&&d<r.end);
export const feedToken=()=>crypto.randomUUID().replace(/-/g,"")+crypto.randomUUID().replace(/-/g,"");
export function validateURL(raw:string){const u=new URL(raw.replace(/^webcal:/i,"https:"));const host=u.hostname.toLowerCase();if(u.protocol!=="https:"||u.username||u.password||(u.port&&u.port!=="443")||!host.includes(".")||/^[\d.]+$/.test(host)||host.includes(":")||/\.(local|localhost|internal|test|invalid|home|lan|onion)$/.test(host)||host.endsWith(".chatgpt.site")||host==="chatgpt.com")throw Error("Use a public HTTPS iCal feed from your provider.");return u.href;}
function parseDate(raw:string){const m=raw.match(/^(\d{4})(\d{2})(\d{2})(?:T\d{6}Z?)?$/);if(!m)throw Error("Unsupported iCal date format.");const d=m.slice(1,4).join("-");if(!validDate(d))throw Error("Invalid iCal date.");return d;}
export function parseIcal(text:string,p:Property):Booking[]{
 const lines=text.replace(/^\uFEFF/,"").replace(/\r\n/g,"\n").replace(/\n[ \t]/g,"").split("\n").map(x=>x.replace(/\r$/,""));
 if(!lines.some(x=>x.trim().toUpperCase()==="BEGIN:VCALENDAR")||!lines.some(x=>x.trim().toUpperCase()==="END:VCALENDAR"))throw Error("Provider did not return a valid iCalendar file.");
 const output:Booking[]=[];let ev:Record<string,string>|null=null, nested=0;
 for(const line of lines){const i=line.indexOf(":");if(i<0)continue;const key=line.slice(0,i).split(";")[0].toUpperCase(),value=line.slice(i+1).trim();
 if(key==="BEGIN"&&value.toUpperCase()==="VEVENT"){if(ev)throw Error("Malformed event.");ev={};nested=0;continue}
 if(!ev)continue;
 if(key==="BEGIN"){nested++;continue}if(key==="END"&&nested){nested--;continue}
 if(key==="END"&&value.toUpperCase()==="VEVENT"){const e=ev;ev=null;
 if(e.STATUS?.toUpperCase()==="CANCELLED"||e.TRANSP?.toUpperCase()==="TRANSPARENT"||e.UID?.endsWith("@diviq-"+p.id))continue;
 if(e.RRULE||e.RDATE||e.EXDATE||e["RECURRENCE-ID"])throw Error("Recurring iCal events are not supported; use a reservation availability feed.");
 if(!e.DTSTART)throw Error("An event is missing DTSTART.");
 const start=parseDate(e.DTSTART);let end=e.DTEND?parseDate(e.DTEND):addDays(start,1);
 if(!e.DTEND&&e.DURATION){const d=e.DURATION.match(/^P(?:(\d+)W)?(?:(\d+)D)?$/);if(!d)throw Error("Unsupported event duration.");end=addDays(start,Number(d[1]||0)*7+Number(d[2]||0));}
 if(end<start)throw Error("Invalid event date range.");if(end===start){if(e.DTSTART.includes("T"))end=addDays(start,1);else throw Error("Invalid all-day event range.");}
 const uid=e.UID||start+"-"+end;
 output.push({id:"ical:"+p.id+":"+uid,property:p.id,guest:"External reservation",start,end,type:"external",source:"iCal",amount:"",notes:"Managed by the external calendar",imported:true});if(output.length>10000)throw Error("Calendar contains too many events.");continue;}
 if(nested===0)ev[key]=value;
 }
 if(ev)throw Error("Incomplete calendar event.");
 return [...new Map(output.map(x=>[x.id,x])).values()];
}
export function serializeIcal(p:Property,bookings:Booking[]){const stamp=new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d+Z$/,"Z");const dates=[...bookings.filter(b=>b.property===p.id),...(p.restrictions||[]).filter(r=>r.kind==="stopSell")].sort((a,b)=>a.start.localeCompare(b.start));let ranges:{start:string,end:string}[]=[];for(const b of dates){let r=ranges[ranges.length-1];if(r&&r.end>=b.start){if(b.end>r.end)r.end=b.end;}else ranges.push({start:b.start,end:b.end});}
 return ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//DIVIQ//Availability//EN","CALSCALE:GREGORIAN","METHOD:PUBLISH",...ranges.flatMap(r=>["BEGIN:VEVENT","UID:"+r.start.replaceAll("-","")+"-"+r.end.replaceAll("-","")+"@diviq-"+p.id,"DTSTAMP:"+stamp,"DTSTART;VALUE=DATE:"+r.start.replaceAll("-",""),"DTEND;VALUE=DATE:"+r.end.replaceAll("-",""),"SUMMARY:Unavailable","TRANSP:OPAQUE","END:VEVENT"]),"END:VCALENDAR",""].join("\r\n");}
