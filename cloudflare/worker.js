import { ASSETS, MIDMAR_LOGO_B64 } from "./assets.js";

const APP_VERSION = "2.6.8";
const json = (data,status=200,headers={}) => new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store",...headers}});
const text = (value,status=200,headers={}) => new Response(value,{status,headers});
const now = () => Date.now();
const cookie = (request,key) => { const raw=request.headers.get("cookie")||""; const p=raw.split(/;\s*/).find(x=>x.startsWith(key+"=")); return p?p.slice(key.length+1):""; };
const token = (bytes=32) => { const b=crypto.getRandomValues(new Uint8Array(bytes)); return Array.from(b,x=>x.toString(16).padStart(2,"0")).join(""); };
const randomInt = max => { const b=new Uint32Array(1);crypto.getRandomValues(b);return b[0]%max; };
const first = async (env,sql,...args) => env.DB.prepare(sql).bind(...args).first();
const all = async (env,sql,...args) => (await env.DB.prepare(sql).bind(...args).all()).results||[];
const run = async (env,sql,...args) => env.DB.prepare(sql).bind(...args).run();
const batch = async (env,statements) => statements.length?env.DB.batch(statements):[];
const stmt = (env,sql,...args) => env.DB.prepare(sql).bind(...args);
const cookieHeader = sid => "sid="+sid+"; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=31536000";
const authUser = async (request,env) => {
 const sid=cookie(request,"sid");
 if(!/^[a-f0-9]{64}$/.test(sid))return null;
 return first(env,"SELECT t.id,t.username,t.email,t.provider,t.role,t.display_name,t.email_verified,t.onboarding_version FROM sessions s JOIN teachers t ON t.id=s.teacher_id WHERE s.sid=?",sid);
};
const requireUser = async (request,env) => authUser(request,env);
const requireTeacher = async (request,env) => {const u=await authUser(request,env);return u&&u.role==="teacher"?u:null;};
const requireStudent = async (request,env) => {const u=await authUser(request,env);return u&&u.role==="student"?u:null;};
const hex = bytes => Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,"0")).join("");
const unhex = value => new Uint8Array((value.match(/.{2}/g)||[]).map(x=>parseInt(x,16)));
const hashPassword = async password => {
 const salt=crypto.getRandomValues(new Uint8Array(16)),iterations=210000;
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt,iterations,hash:"SHA-256"},key,256);
 return "pbkdf2$"+iterations+"$"+hex(salt)+"$"+hex(bits);
};
const verifyPassword = async (password,stored) => {
 try{
  const [scheme,count,salt,expected]=String(stored||"").split("$");
  if(scheme!=="pbkdf2"||Number(count)<100000||!salt||!expected)return false;
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
  const bits=new Uint8Array(await crypto.subtle.deriveBits({name:"PBKDF2",salt:unhex(salt),iterations:Number(count),hash:"SHA-256"},key,256));
  const actual=unhex(expected);if(actual.length!==bits.length)return false;
  let diff=0;for(let i=0;i<bits.length;i++)diff|=bits[i]^actual[i];return diff===0;
 }catch{return false;}
};
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)&&value.length<=254;
const accessIdsForTeacher = async (env,teacherId,ids) => {
 const idsIn=[...new Set((Array.isArray(ids)?ids:[]).map(Number).filter(x=>Number.isInteger(x)&&x>0))];
 if(!idsIn.length)return [];
 const found=await all(env,"SELECT id FROM student_groups WHERE teacher_id=? AND id IN ("+idsIn.map(()=>"?").join(",")+")",teacherId,...idsIn);
 if(found.length!==idsIn.length)throw Error("إحدى مجموعات الطلاب غير موجودة ضمن حسابك");
 return idsIn;
};
const saveQuizStudentGroups = async (env,quizId,teacherId,ids) => {
 const valid=await accessIdsForTeacher(env,teacherId,ids);
 await batch(env,[stmt(env,"DELETE FROM quiz_student_groups WHERE quiz_id=?",quizId),...valid.map(id=>stmt(env,"INSERT INTO quiz_student_groups(quiz_id,student_group_id) VALUES(?,?)",quizId,id))]);
};
const checkedStudentIds = async (env,emails) => {
 const list=[...new Set((Array.isArray(emails)?emails:[]).map(x=>String(x||"").trim().toLowerCase()).filter(Boolean))];
 if(!list.length)throw Error("أدخل بريدًا إلكترونيًا واحدًا على الأقل");
 const found=[];
 for(const email of list){
  const user=await first(env,"SELECT id,email,display_name,role,email_verified FROM teachers WHERE email=?",email);
  if(!user)throw Error("هذا البريد غير مسجل في مِضمار: "+email);
  if(user.role!=="student")throw Error("هذا الحساب ليس حساب طالب: "+email);
  if(!user.email_verified)throw Error("لم يتم توثيق بريد الطالب بعد: "+email+" — على الطالب ربط حسابه بـGoogle من الإعدادات أولًا");
  found.push(user);
 }
 return found;
};
const fail = (message,status=400) => json({error:message},status);

const geminiFailure = (data,status,operation) => {
 const code=String(data?.error?.status||"").slice(0,80);
 const detail=String(data?.error?.message||"").replace(/AIza[0-9A-Za-z_-]{20,}/g,"[hidden]").slice(0,240);
 let reason;
 if(status===400)reason="رفضت Google الطلب. قد تكون الصورة أو صيغة البيانات غير مدعومة.";
 else if(status===401)reason="مفتاح Gemini غير صحيح أو منتهي.";
 else if(status===403)reason="المفتاح لا يملك صلاحية Gemini API أو أن الخدمة غير مفعلة في مشروع Google.";
 else if(status===404)reason="النموذج المطلوب غير متاح لهذا المفتاح أو المشروع.";
 else if(status===429)reason="تم تجاوز حصة Gemini أو عدد الطلبات المسموح بها. انتظر قليلًا أو تحقق من الحصة والفوترة.";
 else if(status>=500)reason="خدمة Google Gemini تواجه عطلًا مؤقتًا.";
 else reason="تعذر إكمال طلب Gemini.";
 console.error("Gemini API error",JSON.stringify({operation,status,code,detail}));
 return fail(reason+(code?" ["+code+"]":"")+(detail?" — "+detail:""),status===429?429:502);
};
const AI_QUESTIONS_SCHEMA = {
 type:"object",
 properties:{questions:{type:"array",items:{type:"object",properties:{
  type:{type:"string",enum:["mc","tf","order"]},
  text:{type:"string"},
  options:{type:"array",items:{type:"string"}},
  correct:{type:["integer","null"]},
  points:{type:"integer"}
 },required:["type","text","options","correct","points"]}}},
 required:["questions"]
};
const callGemini = async (env,payload,operation) => {
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),60000);
 try{
  const parts=payload.contents?.[0]?.parts||[];
  const input=parts.map(part=>part.text!==undefined?{type:"text",text:part.text}:part.inlineData?{type:"image",data:part.inlineData.data,mime_type:part.inlineData.mimeType}:null).filter(Boolean);
  const systemText=(payload.systemInstruction?.parts||[]).map(x=>x.text||"").join("\n");
  const gc=payload.generationConfig||{};
  const requestBody={model:"gemini-3.8-flash",input,store:false,generation_config:{temperature:gc.temperature,max_output_tokens:gc.maxOutputTokens}};
  if(systemText)requestBody.system_instruction=systemText;
  if(gc.responseMimeType==="application/json")requestBody.response_format={type:"text",mime_type:"application/json",schema:AI_QUESTIONS_SCHEMA};
  Object.keys(requestBody.generation_config).forEach(k=>requestBody.generation_config[k]===undefined&&delete requestBody.generation_config[k]);
  const response=await fetch("https://generativelanguage.googleapis.com/v1beta/interactions",{method:"POST",headers:{"x-goog-api-key":env.GEMINI_API_KEY,"content-type":"application/json","Api-Revision":"2026-05-20"},body:JSON.stringify(requestBody),signal:controller.signal});
  const raw=await response.text();let data={};try{data=JSON.parse(raw)}catch{}
  if(!response.ok)return {error:geminiFailure(data,response.status,operation)};
  const output=String(data.output_text||"").trim()||(data.steps||[]).filter(x=>x.type==="model_output").flatMap(x=>x.content||[]).filter(x=>x.type==="text").map(x=>x.text||"").join("\n").trim();
  if(data.status&&data.status!=="completed")return {error:fail("انتهى طلب Gemini بحالة "+String(data.status)+". أعد المحاولة.",502)};
  return {data:{candidates:[{content:{parts:output?[{text:output}]:[]}}],model:data.model||"gemini-3.8-flash"}};
 }catch(error){
  const aborted=error?.name==="AbortError";
  console.error("Gemini network error",operation,aborted?"timeout":String(error?.message||error).slice(0,180));
  return {error:fail(aborted?"انتهت مهلة الاتصال بخدمة Gemini. حاول مرة أخرى.":"تعذر الوصول إلى Google Gemini من الخادم. تحقق من اتصال الخدمة وحاول مجددًا.",502)};
 }finally{clearTimeout(timer)}
};

const bodyOf = async request => {try{return await request.json()}catch{return {}}};
const questionsFor = async (env,id) => (await all(env,"SELECT * FROM questions WHERE quiz_id=? ORDER BY pos",id)).map(x=>({...x,options:JSON.parse(x.options||"[]")}));
const ownedQuiz = async (env,id,tid) => first(env,"SELECT * FROM quizzes WHERE id=? AND teacher_id=?",id,tid);
const newCode = async env => {for(let i=0;i<30;i++){const c=String(100000+randomInt(900000));if(!await first(env,"SELECT id FROM quizzes WHERE code=?",c))return c;}throw Error("تعذر إنشاء رمز جديد");};
const quizFields = b => {
 const title=String(b.title||"").trim();if(!title)throw Error("اسم المسابقة مطلوب");
 return [title,String(b.description||""),String(b.image||""),Math.max(0,Number(b.time_limit)||0),b.shuffle_q?1:0,b.shuffle_a?1:0,b.show_correct?1:0,b.allow_retry?1:0,b.start_at||null,b.end_at||null,["groups","students"].includes(b.participation_mode)?b.participation_mode:"groups",["qr","roster","both"].includes(b.entry_mode)?b.entry_mode:"both",["free","sequential","teacher"].includes(b.progression_mode)?b.progression_mode:"sequential"];
};
const saveQuestions = async (env,id,list) => {
 const stmts=[stmt(env,"DELETE FROM questions WHERE quiz_id=?",id)];
 for(let i=0;i<list.length;i++){
  const x=list[i]||{},type=["tf","order"].includes(x.type)?x.type:"mc",opts=type==="tf"?["صح","خطأ"]:(Array.isArray(x.options)?x.options.map(String).filter(v=>v.trim()):[]);
  if(!String(x.text||"").trim())throw Error("نص السؤال مطلوب");
  if(opts.length<2||opts.length>6)throw Error("الخيارات من 2 إلى 6");
  if(type==="order"&&opts.some(v=>!v.trim()))throw Error("أكمل عناصر سؤال الترتيب");
  if(type!=="order"&&(x.correct===null||x.correct===undefined||!Number.isInteger(Number(x.correct))||Number(x.correct)<0||Number(x.correct)>=opts.length))throw Error("حدد الإجابة الصحيحة");
  stmts.push(stmt(env,"INSERT INTO questions(quiz_id,pos,type,text,image,points,options,correct) VALUES(?,?,?,?,?,?,?,?)",id,i,type,String(x.text).trim(),String(x.image||""),Math.max(1,Number(x.points)||1),JSON.stringify(opts),type==="order"?-1:Number(x.correct)));
 }
 await batch(env,stmts);
};
const saveRoster = async (env,id,names) => {
 const list=String(names||"").split(/[\n,،]+/).map(x=>x.trim().slice(0,40)).filter(Boolean),seen=new Set(),stmts=[stmt(env,"DELETE FROM quiz_roster WHERE quiz_id=? AND claimed=0",id)];
 for(const name of list){const key=name.toLocaleLowerCase("ar");if(!seen.has(key)){seen.add(key);stmts.push(stmt(env,"INSERT OR IGNORE INTO quiz_roster(quiz_id,name) VALUES(?,?)",id,name));}}
 await batch(env,stmts);
};
const ranking = async (env,z) => {
 const total=await first(env,"SELECT COALESCE(SUM(points),0) t,COUNT(*) n FROM questions WHERE quiz_id=?",z.id);
 const rows=await all(env,`SELECT g.id,g.name,g.started,g.finished,COUNT(a.id) answered,COALESCE(SUM(a.correct),0) correct,COALESCE(SUM(a.points),0) score,MAX(a.at) last FROM groups g LEFT JOIN answers a ON a.group_id=g.id WHERE g.quiz_id=? GROUP BY g.id`,z.id);
 const mapped=rows.map(r=>({...r,done:r.finished?1:0,duration:Math.round(((r.finished||r.last||r.started)-r.started)/1000)}));
 mapped.sort((a,b)=>b.score-a.score||a.duration-b.duration||a.id-b.id);
 mapped.forEach((r,i)=>{const p=mapped[i-1];r.rank=p&&p.score===r.score&&p.duration===r.duration?p.rank:i+1;r.tie=mapped.some(o=>o!==r&&o.score===r.score&&o.duration===r.duration)});
 return {rows:mapped,totalPoints:total.t,nq:total.n};
};
const boardData = async (env,z) => {
 const r=await ranking(env,z),hidden=z.board==="hidden";
 const qs=await all(env,"SELECT id,te --- TRUNCATED --- 60,584 chars