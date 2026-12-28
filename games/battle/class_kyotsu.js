/* ================= 授業モードの「共通テストセット」 2026-12-27 =================
   共通テスト化学クエスト（games/kyotsu-quest/data.js の DATA）の問題を、授業モードの形にする。
   写しは作らずクエストのデータをそのまま読むので、クエストの問題を直せば授業モードにも反映される。
   ふつうのオンライン対戦には出さない（class.html だけで読み込む）。

   範囲（ルームの genre）： F:kyo 全体 / F:kyo_ino 分野ごと / F:kyo_ino:3 その分野の単元（0から）
   うしろに /calc（計算ありだけ）か /nocalc（計算なしだけ）を付けられる。例 F:kyo_ino:3/nocalc
   問題ID： "kyo|ino-01-01|2031"（最後は記述の並び。正誤の組合せの問題は並べ替えないので 01234567）
   問題の形は RB.questions と同じ {id,genre,q,pic,multi,ci,choices:[{html,ok}],explanation} に次を足したもの：
     long:true  記述が長い問題（画面の割り付けを変える）
     exps       四択のとき、並べ替えた後の記述ごとの解説 */
const KYOTSU=(function(){
  const KEY='kyo';
  const COMBOS=['正正正','正正誤','正誤正','正誤誤','誤正正','誤正誤','誤誤正','誤誤誤'], KANA='アイウ';
  /* 計算ありの問題（data.js の id から分野を除いたもの）。data.js は自動生成なので、印はこちらに持つ。
     基準：係数・分子量・割合などから数や量を計算しないと正誤が決まらない記述が、1つでもあるもの。
     酸化数・異性体の数・原子の個数を数えるだけのもの、「分子量が大きいほど沸点が高い」のような性質だけのものは含めない。
     問題を増やしたり番号を変えたりしたら、ここも見直す（書いていない問題は計算なしになる） */
  const CALC_IDS={
    ino:'01-06 02-04 02-07 03-02 03-04 03-06 03-10 04-08 04-09 04-10 05-02 05-05 05-10 06-04 '+
      '06-05 06-06 06-07 06-09 07-06 08-04 08-08 08-10 09-02 09-04 10-06 10-09 10-10 11-03 '+
      '11-06 11-07 11-09 12-04 12-05 12-09 13-05 13-07 13-10 14-02 15-07 15-08 16-10 17-03 '+
      '17-06 17-08 17-09 18-09 20-10',
    ali:'02-03 02-07 02-08 02-10 03-05 03-08 04-05 04-09 05-06 05-07 06-06 06-08 06-10 07-06 '+
      '07-07 07-09 09-01 09-08 10-01 10-04 10-05 10-08 10-10 11-03 11-05 11-10',
    aro:'01-09 02-03 02-07 03-01 03-08 05-07 06-10 07-01 07-03 07-06 07-09 08-05 08-06 08-10',
    pol:'01-08 01-09 02-08 02-09 03-07 03-08 04-07 04-08 04-10 05-08 06-10 07-08 07-09 09-07 '+
      '09-08 12-06 12-07 12-08 13-03 13-06 13-07 13-10 14-10 15-06 16-09 16-10 18-10 19-06',
  };
  const CALC=new Set(Object.entries(CALC_IDS).flatMap(([f,s])=>s.split(' ').map(n=>f+'-'+n)));
  const CALC_LABEL={calc:'計算あり',nocalc:'計算なし'};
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
  const isKyotsu=genre=>/^(F:)?kyo([_:/]|$)/.test(genre||'');
  function parse(genre){
    const m=/^F:kyo(?:_(\w+))?(?::(\d+))?(?:\/(calc|nocalc))?$/.exec(genre||'');
    const cats=D&&m?D.categories.filter(c=>!m[1]||c.field===m[1]):[];
    return {field:m&&m[1]||'', cats:m&&m[2]!=null?cats.slice(+m[2],+m[2]+1):cats, unit:m&&m[2]!=null, calc:m&&m[3]||''};
  }
  function pick(cats,calc){
    const names=new Set(cats.map(c=>c.name));
    return D.items.filter(it=>names.has(it.cat)&&(!calc||CALC.has(it.id)===(calc==='calc')));
  }
  // calc は '' / 'calc' / 'nocalc'。当てはまる問題がない単元は出さない
  function scopeOptions(fkey,calc){
    if(!D) return [];
    const {cats}=parse('F:'+fkey), tail=calc?'/'+calc:'';
    const o=(value,label,cs)=>({value:value+tail,n:pick(cs,calc).length,label});
    return [o('F:'+fkey,'全範囲',cats)].concat(fkey===KEY?[]:cats.map((c,i)=>o('F:'+fkey+':'+i,c.label,[c])))
      .filter(x=>x.n).map(x=>({value:x.value,label:`${x.label}（${x.n}問）`}));
  }
  function scopeLabel(genre){
    const p=parse(genre), f=FIELDS.find(x=>x[0]===p.field)||FIELDS[0];
    return '共通テスト '+f[1]+(p.unit&&p.cats[0]?'：'+p.cats[0].label:'')+(p.calc?`（${CALC_LABEL[p.calc]}）`:'');
  }
  function shuffle(a){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }
  function buildPool(genre){
    if(!D) throw new Error('問題データを読み込めませんでした');
    const p=parse(genre);
    return shuffle(pick(p.cats,p.calc)).map(it=>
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
