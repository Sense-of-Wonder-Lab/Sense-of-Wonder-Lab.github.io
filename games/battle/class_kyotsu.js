/* ================= 授業モードの「共通テストセット」 2026-12-27 =================
   共通テスト化学クエスト（games/kyotsu-quest/data.js の DATA）の問題を、授業モードの形にする。
   写しは作らずクエストのデータをそのまま読むので、クエストの問題を直せば授業モードにも反映される。
   ふつうのオンライン対戦には出さない（class.html だけで読み込む）。

   範囲（ルームの genre）： F:kyo 全体 / F:kyo_ino 分野ごと / F:kyo_ino:3 その分野の単元（0から）
   問題ID： "kyo|ino-01-01|2031"（最後は記述の並び。正誤の組合せの問題は並べ替えないので 01234567）
   問題の形は RB.questions と同じ {id,genre,q,pic,multi,ci,choices:[{html,ok}],explanation} に次を足したもの：
     long:true  記述が長い問題（画面の割り付けを変える）
     exps       四択のとき、並べ替えた後の記述ごとの解説 */
const KYOTSU=(function(){
  const KEY='kyo';
  const COMBOS=['正正正','正正誤','正誤正','正誤誤','誤正正','誤正誤','誤誤正','誤誤誤'], KANA='アイウ';
  let D=null, P=null, items=null;
  function load(){
    if(!P) P=new Promise((resolve,reject)=>{
      const s=document.createElement('script');
      s.src='../kyotsu-quest/data.js';
      s.onload=()=>{ D=DATA; items=new Map(D.items.map(it=>[it.id,it])); resolve(); };
      s.onerror=()=>{ P=null; s.remove(); reject(new Error('問題データを読み込めませんでした。通信を確認してね')); };
      document.head.appendChild(s);
    });
    return P;
  }
  // 書体の印（~o~ は斜体、‹ › は式のかたまり）の扱いは kyotsu-quest/index.html の fmt・expHTML と同じ
  const fmt=t=>String(t).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))
    .replace(/[‹›]/g,'').replace(/~([^~]+)~/g,'<i>$1</i>')
    .replace(/(^|[^A-Za-z<\/])([omp])-/g,'$1<i>$2</i>-')
    .replace(/([−－])(?=[A-Z])/g,'$1\u2060');
  function exp(e){
    const m=/^(正しい|誤り|正|誤)。/.exec(e);
    return m?`<b class="${m[1][0]==='正'?'t':'f'}">${m[1]}</b>。${fmt(e.slice(m[0].length))}`:fmt(e);
  }
  const FIELDS=[['','全分野'],['ino','無機'],['ali','脂肪族'],['aro','芳香族'],['pol','高分子']];
  const fieldList=()=>FIELDS.map(([k,l])=>({key:k?KEY+'_'+k:KEY,label:'共通テスト '+l}));
  const isKyotsu=genre=>/^(F:)?kyo(_|:|$)/.test(genre||'');
  function parse(genre){
    const m=/^F:kyo(?:_(\w+))?(?::(\d+))?$/.exec(genre||'');
    const cats=D&&m?D.categories.filter(c=>!m[1]||c.field===m[1]):[];
    return {field:m&&m[1]||'', cats:m&&m[2]!=null?cats.slice(+m[2],+m[2]+1):cats, unit:m&&m[2]!=null};
  }
  const count=cats=>cats.reduce((n,c)=>n+c.count,0);
  function scopeOptions(fkey){
    if(!D) return [];
    const {cats}=parse('F:'+fkey);
    const all=[{value:'F:'+fkey,label:`全範囲（${count(cats)}問）`}];
    return fkey===KEY?all:all.concat(cats.map((c,i)=>({value:'F:'+fkey+':'+i,label:`${c.label}（${c.count}問）`})));
  }
  function scopeLabel(genre){
    const p=parse(genre), f=FIELDS.find(x=>x[0]===p.field)||FIELDS[0];
    return '共通テスト '+f[1]+(p.unit&&p.cats[0]?'：'+p.cats[0].label:'');
  }
  function shuffle(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
  function buildPool(genre){
    if(!D) throw new Error('問題データを読み込めませんでした');
    const names=new Set(parse(genre).cats.map(c=>c.name));
    return shuffle(D.items.filter(it=>names.has(it.cat))).map(it=>
      KEY+'|'+it.id+'|'+(it.k==='組'?'01234567':shuffle(it.o.map((_,i)=>i)).join('')));
  }
  function get(id){
    const [,iid,perm]=id.split('|'), it=items&&items.get(iid);
    if(!it||!perm) return null;
    const combo=it.k==='組', opts=combo?COMBOS:it.o, order=perm.split('').map(Number);
    if(order.length!==opts.length||order.some(i=>!(i<opts.length))) return null;
    const c=D.categories.find(x=>x.name===it.cat), key=t=>`<span class="key">${t}</span>`;
    const q=combo
      ? `<div>${fmt(it.t)}に関する次の記述ア〜ウについて、${key('正誤の組合せ')}として正しいものはどれか。</div>${it.o.map((t,i)=>`<div class="st"><b>${KANA[i]}</b><span>${fmt(t)}</span></div>`).join('')}`
      : `${fmt(it.t)}に関する記述として、${key(it.k==='誤'?'誤りを含むもの':'正しいもの')}はどれか。`;
    return {id, field:KEY, genre:'共通テスト｜'+(c?c.name:it.cat), q, pic:'', srcs:[], multi:false, ci:false, long:true, combo,
      choices:order.map(i=>({html:fmt(opts[i]),ok:i===it.a-1})),
      exps:combo?null:order.map(i=>exp(it.e[i])),
      explanation:combo?it.e.map((e,i)=>`<div>${KANA[i]}　${exp(e)}</div>`).join(''):exp(it.e[it.a-1])};
  }
  return {load,isKyotsu,isId:id=>id.startsWith(KEY+'|'),fieldList,scopeOptions,scopeLabel,buildPool,get};
})();
