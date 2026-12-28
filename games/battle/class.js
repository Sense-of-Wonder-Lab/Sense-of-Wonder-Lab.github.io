/* ================= 授業モード（先生が進行・教室のモニターに映す） 2026-12-27 =================
   オンライン対戦（battle.js）との違い：各自のペースではなく、全員が同じ問題を同時に解く。先生が
   「締切 → 正解発表 → 次の問題」と進める。問題データは battle.js の RB.questions を使う（写しは作らない）。

   先生の画面（モニター）は2つを切り替えられる：
     grid    … 人数分に分割し、正解発表で一斉に ○／× を出す
     choices … 選択肢を並べ、締切のあと誰がどれを選んだかを出す
   URL： class.html#1234 … 生徒として参加（QRコードの中身）
         class.html#host-1234 … そのルームを作った先生の画面（再読み込み・スマホでの遠隔操作用）
         ?demo=1 … 同じアカウントでもタブごとに別の生徒になる（動作確認用）

   Firebase は対戦と同じ mpRooms/{code} を使う。ルールは battle.js 冒頭。
   ルームを作れるのは管理者だけ（画面では RB.isAdmin()、サーバーでは 2026-12-27 のルールで防ぐ）。
     meta    {mode:'class', status:'class', host(uid), hostName, genre, created, log, round, phase, view,
              qs:[問題ID], idx, startAt, limit(秒・0はなし), kick:{pid:true}, final:{pid:[順位,正解数]}}
             phase … lobby 待機 / ask 回答中 / closed 締切 / reveal 正解発表 / end 結果 / bye 解散
             status を 'wait' にしないので、対戦の「開設中のルーム」には出ない
     members/{pid} {name, joined}   conn/{pid} true か 切断時刻
     ans_{round}/{pid}/{idx} {c:選んだ番号を並べた文字列（例 "02"）, t:出題からのms}
   記録は対戦と同じ mpLog（管理画面の「対戦記録」に出る）。a/{i} に選んだ選択肢 c も残す */
(function(){
  const ROOT='mpRooms', LOG='mpLog', ROOM_TTL=3*3600*1000;
  const MAX_STUDENTS=50;       // 1ルームの生徒の上限
  const READY_MS=3500;         // 1問目の前のカウントダウン
  const GRACE_MS=800;          // 時間切れのあと、締め切るまでの余裕（通信の遅れの分）
  const NAME_KEY='classNames_v1', SET_KEY='classSettings_v1';
  const N_OPTS=[5,10,15,20], LIMIT_OPTS=[0,10,15,20,30,45,60,90,120,180];
  const KY_LIMIT=60;            // 共通テストセットの最初の制限時間（クエストと同じ1問60秒）
  const DEMO=/[?&]demo=1\b/.test(location.search);
  // 問題：対戦と同じ5分野（RB.questions）＋共通テストセット（class_kyotsu.js）
  const BQ=RB.questions, KY=KYOTSU, kyQ=new Map();
  const Q=id=>{
    if(!KY.isId(id)) return BQ.get(id);
    if(!kyQ.has(id)){ const q=KY.get(id); if(q) kyQ.set(id,q); }
    return kyQ.get(id);
  };
  const pickSet=genre=>KY.isKyotsu(genre)?KY:BQ;
  const QS={get:Q, preload:BQ.preload, loadAll:()=>Promise.all([BQ.loadAll(),Promise.allSettled([KY.load()])]).then(x=>x.flat()),
    fieldList:()=>BQ.fieldList().concat(KY.fieldList()),
    scopeOptions:(f,calc)=>pickSet(f).scopeOptions(f,calc), scopeLabel:g=>pickSet(g).scopeLabel(g), buildPool:g=>pickSet(g).buildPool(g)};
  const app=document.getElementById('app');
  const $=id=>document.getElementById(id);
  const TS=()=>firebase.database.ServerValue.TIMESTAMP;
  const esc=t=>String(t==null?'':t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const load=(k,d)=>{ try{ return JSON.parse(localStorage.getItem(k))||d; }catch(e){ return d; } };
  const save=(k,v)=>{ try{ localStorage.setItem(k,JSON.stringify(v)); }catch(e){} };
  // 中身が同じなら書き換えない（回答が届くたびに画面全体がちらつかないように）
  function setHTML(el,html){ if(el&&el._html!==html){ el._html=html; el.innerHTML=html; return true; } return false; }
  /* ダークモードの切り替え（各クエストと同じ swTheme に保存）。画面は作り直さず色だけ変わる */
  const themeBtn=cls=>`<button type="button" class="btn quiet themebtn ${cls||''}" data-themebtn><span class="l">🌙 ダーク</span><span class="d">☀️ ライト</span></button>`;
  document.addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b) return;
    if('themebtn' in b.dataset){
      const next=document.documentElement.getAttribute('data-theme')==='navy'?'default':'navy';
      try{ localStorage.setItem('swTheme',next); }catch(err){}
      document.documentElement.setAttribute('data-theme',next);
    }
    if(e.detail&&b.closest('.ctrl')) b.blur();  // 押したボタンに焦点が残ると、スペースキーで次へ進めない
  });
  let toastTimer=null;
  function toast(msg){ const t=$('toast'); t.textContent=msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove('show'),2600); }

  let db=null, offset=0, online=true, room=null;
  const serverNow=()=>Date.now()+offset;
  function getDb(){
    if(db) return db;
    db=firebase.database();
    db.ref('.info/serverTimeOffset').on('value',s=>{ offset=s.val()||0; });
    db.ref('.info/connected').on('value',s=>{ online=s.val()===true; if(room) room.render(); });
    return db;
  }
  function me(){
    const u=LB.currentUser();
    if(!DEMO) return {pid:u.uid, uid:u.uid, name:u.nickname||''};
    let tag=null;
    try{ tag=sessionStorage.getItem('classDemoTag'); }catch(e){}
    if(!tag){
      tag=Math.random().toString(36).slice(2,6);
      try{ sessionStorage.setItem('classDemoTag',tag); }catch(e){}
    }
    return {pid:u.uid+'-'+tag, uid:u.uid, name:'デモ'+tag};
  }
  function newRoom(code){
    return {code, ref:getDb().ref(ROOT+'/'+code), offs:[], meta:null, mount:null, render(){}};
  }
  function listen(r,ref,cb){ ref.on('value',cb); r.offs.push(()=>ref.off('value',cb)); }
  function closeRoom(){
    if(!room) return;
    room.offs.forEach(f=>f()); clearInterval(room.tick);
    room=null;
  }
  const logRef=(r,round)=>getDb().ref(LOG+'/'+r.meta.log+'/rounds/'+round);
  const logErr=e=>console.warn('[CLASS] log',e);

  /* ---------- 問題 ---------- */
  const imgOf=html=>html.replace(/class="rb-(qimg|cimg)"/g,'class="$1"');
  const NUM='①②③④⑤⑥⑦⑧⑨';
  const picksOf=a=>a&&typeof a.c==='string' ? a.c.split('').map(Number) : null;
  function isRight(q,a){ const p=picksOf(a); return !!p&&p.length>0&&q.choices.every((c,i)=>c.ok===p.includes(i)); }
  const rightHTML=q=>q.choices.map((c,i)=>c.ok?(q.ox?'':NUM[i]+' ')+imgOf(c.html):'').filter(Boolean).join('　');
  const rightNo=q=>q.choices.map((c,i)=>c.ok?NUM[i]:'').join('');
  const preload=(r,i)=>{ const id=(r.meta.qs||[])[i]; if(id) QS.preload(Q(id)); };

  /* ================= 入口 ================= */
  function home(code,msg){
    closeRoom();
    if(location.hash) history.replaceState(null,'',location.pathname+location.search);
    const m=me(), names=load(NAME_KEY,{});
    app.innerHTML=`<div class="page">
      <div class="shead"><a class="back nm" href="index.html">← オンライン対戦へ</a>${themeBtn('mini')}</div>
      <h1>🏫 授業モード</h1>
      <form class="card" id="joinForm">
        <h2>生徒として参加する</h2>
        <label for="cCode">前の画面に出ている4桁のコード</label>
        <input class="code" id="cCode" type="tel" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(code||'')}">
        <label for="cName">名前（前の画面に映ります）</label>
        <input id="cName" maxlength="10" autocomplete="off" value="${esc(DEMO?m.name:names[m.uid]||m.name)}">
        <button class="btn main" id="cJoin">参加する</button>
      </form>
      <div class="err" id="cErr" role="alert">${esc(msg||'')}</div>
      <div class="card" id="cTeacher" hidden>
        <h2>先生：授業を始める</h2>
        <div class="muted">この画面を教室のモニターに映してください。生徒はQRコードか4桁のコードで参加します（最大${MAX_STUDENTS}人）。</div>
        <button class="btn" id="cHost">ルームを作る</button>
      </div></div>`;
    const inp=$('cCode'), err=$('cErr');
    inp.oninput=()=>{ inp.value=inp.value.replace(/\D/g,'').slice(0,4); };
    const run=(btn,p)=>{ err.textContent=''; btn.disabled=true; p.catch(e=>{ console.warn('[CLASS]',e); btn.disabled=false; err.textContent=(e&&e.message)||'通信できませんでした'; }); };
    $('joinForm').onsubmit=e=>{
      e.preventDefault();
      const name=$('cName').value.trim();
      if(!name){ err.textContent='名前を入れてね'; return; }
      if(!DEMO){ names[m.uid]=name; save(NAME_KEY,names); }
      run($('cJoin'),join(inp.value,name));
    };
    const teacher=$('cTeacher');
    RB.isAdmin().then(ok=>{ teacher.hidden=!ok; });
    $('cHost').onclick=()=>run($('cHost'),create());
  }
  async function readMeta(code){
    if(!/^\d{4}$/.test(code)) throw new Error('4桁の数字を入れてね');
    const meta=(await getDb().ref(ROOT+'/'+code+'/meta').once('value')).val();
    if(!meta||meta.mode!=='class'||!meta.created||serverNow()-meta.created>ROOM_TTL) throw new Error('そのコードの授業は見つかりませんでした');
    return meta;
  }

  /* ================= 先生 ================= */
  // ルームを作って進行できるのは管理者だけ（2026-12-27 先生）。生徒はコードで参加する
  async function needAdmin(){ if(!await RB.isAdmin()) throw new Error('授業モードを始められるのは管理者だけです'); }
  async function create(){
    await needAdmin();
    const m=me(), log=getDb().ref(LOG).push().key;
    for(let i=0;i<10;i++){
      const code=String(1000+Math.floor(Math.random()*9000));
      try{
        await getDb().ref(ROOT+'/'+code).set({meta:{mode:'class',status:'class',host:m.uid,hostName:m.name,genre:'F:ino',created:TS(),log,round:0,phase:'lobby',view:'grid'}});
      }catch(e){
        if(/permission/i.test(String(e&&(e.code||e.message)))) continue;  // 使用中のコード
        throw e;
      }
      getDb().ref(LOG+'/'+log+'/info').set({code,host:m.uid,hostName:m.name,genre:'F:ino',mode:'class',created:TS()}).catch(logErr);
      return host(code);
    }
    throw new Error('ルームを作れませんでした。時間をおいてもう一度試してください');
  }
  async function resumeHost(code){
    await needAdmin();
    const meta=await readMeta(code);
    if(meta.host!==me().uid) throw new Error('このルームを作った先生のアカウントでログインしてください');
    return host(code);
  }
  async function host(code){
    await QS.loadAll();
    closeRoom();
    const r=room=newRoom(code);
    Object.assign(r,{members:{},conn:{},ans:{},ansRound:null,ansOff:null,pressed:0,closing:false,render:renderHost});
    history.replaceState(null,'',location.pathname+location.search+'#host-'+code);
    app.innerHTML='<div class="mon" id="mon"></div>';
    listen(r,r.ref.child('members'),s=>{ r.members=s.val()||{}; renderHost(); });
    listen(r,r.ref.child('conn'),s=>{ r.conn=s.val()||{}; renderHost(); });
    listen(r,r.ref.child('meta'),s=>{
      const meta=s.val();
      if(!meta||meta.phase==='bye'){ home('','ルームを閉じました'); return; }
      r.meta=meta;
      if(meta.round&&r.ansRound!==meta.round){
        if(r.ansOff) r.ansOff();
        r.ansRound=meta.round; r.ans={};
        const ref=r.ref.child('ans_'+meta.round);
        const cb=s2=>{ r.ans=s2.val()||{}; renderHost(); };
        r.ansOff=()=>ref.off('value',cb);
        ref.on('value',cb);
      }
      if(meta.phase==='ask'||meta.phase==='reveal') preload(r,(meta.idx|0)+1);
      renderHost();
    });
    r.offs.push(()=>{ if(r.ansOff) r.ansOff(); });
    r.tick=setInterval(hostTick,100);
  }
  // 参加順の生徒（外した人は除く）
  const byJoin=mem=>Object.keys(mem).sort((a,b)=>(mem[a].joined||0)-(mem[b].joined||0)||a.localeCompare(b));
  function students(r){
    const kick=r.meta.kick||{};
    return byJoin(r.members).filter(p=>!kick[p]);
  }
  // 名前の色：参加順に16色（class.html の .c0〜.c15）。17人目からは同じ色で札の形を変える（.s1・.s2）。
  // 外した人も数に入れるので、途中で人が減っても色は変わらない
  function colorOf(mem,pid){ const k=byJoin(mem).indexOf(pid); return k<0?'':` c${k%16} s${(k/16|0)%3}`; }
  const ansOf=(r,pid,i)=>{ const a=r.ans[pid]; return (a&&a[i])||null; };
  // 今の段階から次へ。ほかの端末（先生のスマホなど）が先に進めていたら何もしない
  function step(changes){
    const r=room, {phase,idx,round}=r.meta;
    return r.ref.child('meta').transaction(m=>{
      if(!m) return m;
      if(m.phase!==phase||(m.idx|0)!==(idx|0)||m.round!==round) return;
      return Object.assign(m,changes);
    },undefined,false).catch(e=>{ console.warn('[CLASS]',e); toast('通信できませんでした。もう一度押してください'); });
  }
  function begin(){
    const r=room, set=load(SET_KEY,{});
    const genre=$('sScope').value, n=+$('sN').value, limit=+$('sLimit').value;
    if(!genre) return;
    save(SET_KEY,Object.assign(set,{field:$('sField').value,genre,n},KY.isKyotsu(genre)?{limitKy:limit,calc:$('sCalc').value}:{limit}));
    const qs=QS.buildPool(genre).slice(0,n), round=(r.meta.round|0)+1;
    const players={}; students(r).forEach(p=>players[p]=r.members[p].name);
    qs.slice(0,2).forEach(id=>QS.preload(Q(id)));
    step({phase:'ask',round,qs,idx:0,genre,limit,startAt:serverNow()+READY_MS,final:null}).then(()=>{
      logRef(r,round).child('start').set({at:TS(),genre,players,mode:'class'}).catch(logErr);
    });
  }
  function next(){
    const r=room, m=r&&r.meta; if(!m) return;
    if(Date.now()-r.pressed<500) return;  // 二度押しで段階を飛ばさない
    r.pressed=Date.now();
    if(m.phase==='lobby') begin();
    else if(m.phase==='ask'){ if(serverNow()>=m.startAt) step({phase:'closed'}); }
    else if(m.phase==='closed') step({phase:'reveal'});
    else if(m.phase==='reveal'){
      if(m.idx+1<m.qs.length) step({phase:'ask',idx:m.idx+1,startAt:serverNow()});
      else{
        const final={}; ranking(r).forEach(x=>{ final[x.pid]=[x.rank,x.score]; });
        step({phase:'end',final});
      }
    }
    else if(m.phase==='end') step({phase:'lobby'});
  }
  function hostTick(){
    const r=room, m=r&&r.meta; if(!m||m.phase!=='ask') return;
    const left=m.startAt-serverNow();
    if(left>0){ const c=$('hReady'); if(c) c.textContent=Math.ceil(left/1000); return; }
    if(!/^game/.test(r.mount||'')) renderHost();
    drawTime($('hTime'),m);
    // 自動で締め切るのは時間切れのときだけ。全員が答えても、選び直せるように先生が締め切るまで待つ（2026-12-27 先生）
    const over=m.limit&&-left>=m.limit*1000+GRACE_MS;
    if(over&&r.closing!==m.round+'-'+m.idx){
      const key=r.closing=m.round+'-'+m.idx;
      step({phase:'closed'}).then(()=>{ if(r.meta.phase==='ask'&&r.closing===key) r.closing=false; });
    }
  }
  function drawTime(box,m){
    if(!box) return;
    box.classList.toggle('off',!m.limit);
    if(!m.limit) return;
    const left=Math.max(0,Math.min(1,1-(serverNow()-m.startAt)/(m.limit*1000)));
    box.firstElementChild.style.width=(m.phase==='ask'?left*100:0)+'%';
    box.classList.toggle('low',left<.25);
  }
  // 正解数の多い順。同じなら正解した問題の回答時間の合計が短い順
  function ranking(r){
    const qs=r.meta.qs.map(Q);
    const list=students(r).map(pid=>{
      let score=0,t=0;
      qs.forEach((q,i)=>{ const a=ansOf(r,pid,i); if(q&&isRight(q,a)){ score++; t+=a.t||0; } });
      return {pid,name:r.members[pid].name,score,t};
    }).sort((a,b)=>b.score-a.score||a.t-b.t);
    list.forEach((x,i)=>{ x.rank=i&&list[i-1].score===x.score&&list[i-1].t===x.t?list[i-1].rank:i+1; });
    return list;
  }
  // idx 問目までの正解数と、連続正解の数
  function scoreOf(r,pid,upto){
    let score=0,streak=0;
    for(let i=0;i<=upto;i++){ const q=Q(r.meta.qs[i]); if(q&&isRight(q,ansOf(r,pid,i))){ score++; streak++; } else streak=0; }
    return {score,streak};
  }

  function renderHost(){
    const r=room, m=r&&r.meta; if(!m) return;
    if(m.phase==='lobby') return renderLobby(r);
    if(m.phase==='end') return renderFinal(r);
    if(m.phase==='ask'&&serverNow()<m.startAt){
      if(mount(r,'ready')) $('mon').innerHTML=`<div class="ready"><div>${esc(QS.scopeLabel(m.genre))}　全${m.qs.length}問</div><div class="num" id="hReady"></div></div>`;
      return;
    }
    renderGame(r);
  }
  function mount(r,key){ if(r.mount===key) return false; r.mount=key; return true; }

  function renderLobby(r){
    const mon=$('mon'), url=location.origin+location.pathname+'#'+r.code;
    if(mount(r,'lobby')){
      const set=Object.assign({field:'ino',genre:'',n:10,limit:30,limitKy:KY_LIMIT,calc:''},load(SET_KEY,{}));
      const qr=qrcode(0,'M'); qr.addData(url); qr.make();
      const opt=(v,cur,label)=>`<option value="${esc(v)}" ${v===cur?'selected':''}>${esc(label)}</option>`;
      mon.innerHTML=`<div class="lobby">
          <div class="panelbox joinbox">
            <div>スマホで読み取って参加</div>${qr.createSvgTag({cellSize:4,margin:8,scalable:true})}
            <div class="url">${esc(url.replace(/^https?:\/\//,'').replace(/#.*/,''))}</div>
            <div>コード</div><div class="bigcode">${esc(r.code)}</div>
          </div>
          <div class="rightcol">
            <div class="panelbox mems"><b id="hCount"></b><div class="memlist" id="hMems"></div></div>
            <div class="panelbox">
              <div class="sets">
                <label>分野<select id="sField">${QS.fieldList().map(f=>opt(f.key,set.field,f.label)).join('')}</select></label>
                <label>範囲<select id="sScope"></select></label>
                <label id="lCalc">計算問題<select id="sCalc">${[['','すべて'],['nocalc','計算なし'],['calc','計算あり']].map(([v,l])=>opt(v,set.calc,l)).join('')}</select></label>
                <label>問題数<select id="sN">${N_OPTS.map(n=>opt(n,set.n,n+'問')).join('')}</select></label>
                <label>制限時間<select id="sLimit">${LIMIT_OPTS.map(s=>opt(s,set.limit,s?s+'秒':'なし')).join('')}</select></label>
              </div>
            </div>
          </div></div>
        <div class="ctrl"><button class="btn main" id="hNext">スタート</button><span class="muted">スペースキーか → キーでも進められます</span><span class="sp"></span>
          ${themeBtn()}<button class="btn quiet fs" id="hFull">全画面</button><button class="btn quiet" id="hBye">ルームを閉じる</button></div>`;
      const scopes=()=>{
        const ky=KY.isKyotsu($('sField').value), o=QS.scopeOptions($('sField').value,$('sCalc').value);
        const cur=($('sScope').value||set.genre).replace(/\/.*/,'');  // 計算の選び方を変えても、選んだ単元は残す
        $('lCalc').hidden=!ky;
        $('sScope').innerHTML=o.length?o.map(x=>opt(x.value,x.value.replace(/\/.*/,'')===cur?x.value:'',x.label)).join(''):'<option value="">読み込めませんでした</option>';
      };
      // 共通テストセットは記述が長いので、制限時間を別に覚えておく
      const field=()=>{ scopes(); $('sLimit').value=KY.isKyotsu($('sField').value)?set.limitKy:set.limit; };
      $('sField').onchange=field; $('sCalc').onchange=scopes; field();
      $('hNext').onclick=next; $('hFull').onclick=full;
      $('hBye').onclick=()=>{ if(confirm('ルームを閉じます。生徒の画面も終了します。よろしいですか？')) r.ref.child('meta').update({phase:'bye',created:0}).catch(()=>toast('閉じられませんでした')); };
      $('hMems').onclick=e=>{
        const b=e.target.closest('[data-pid]'); if(!b) return;
        if(confirm('「'+b.textContent+'」さんをルームから外しますか？')) r.ref.child('meta/kick/'+b.dataset.pid).set(true).catch(()=>toast('外せませんでした'));
      };
    }
    const S=students(r);
    $('hCount').textContent=`参加者 ${S.length}人`;
    $('hNext').disabled=!S.length;
    setHTML($('hMems'),S.map(p=>`<button class="chip${colorOf(r.members,p)}${r.conn[p]===true?'':' off'}" data-pid="${esc(p)}" title="押すとルームから外せます">${esc(r.members[p].name)}</button>`).join('')||'<span class="muted">生徒の参加を待っています</span>');
  }
  function full(){
    if(document.fullscreenElement) document.exitFullscreen();
    else if(document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(()=>{});
  }

  // 共通テストセットは画面の割り付けが違うので、作り直す単位を分ける
  const gameKey=(m,q)=>'game:'+(m.view==='choices'?'choices':'grid')+(q.long?':long':'');
  function renderGame(r){
    const m=r.meta, q=Q(m.qs[m.idx]), view=m.view==='choices'?'choices':'grid';
    if(!q){ toast('問題データを読み込めませんでした。ページを読み込み直してください'); return; }
    if(mount(r,gameKey(m,q))){
      const qa=`<div class="qbox" id="hQ"></div><div class="qbox side"><div class="ans" id="hSide"></div></div>`;
      $('mon').innerHTML=`
        <div class="top"><span class="no" id="hNo"></span><span class="tag" id="hTag"></span><span class="code">コード <b>${esc(r.code)}</b></span></div>
        <div class="time" id="hTime"><i></i></div>
        <div class="stage ${view}${q.long?' long':''}">${view==='grid'
          ? `<div class="strip">${qa}</div><div class="cells" id="hCells"></div>`
          : `<div class="left">${qa}</div><div class="rows" id="hRows"></div>`}</div>
        <div class="ctrl"><button class="btn main" id="hNext"></button>
          <div class="seg"><button data-v="grid" class="${view==='grid'?'on':''}">一斉に○×</button><button data-v="choices" class="${view==='choices'?'on':''}">選択肢と名前</button></div>
          <span class="sp"></span>${themeBtn()}<button class="btn quiet fs" id="hFull">全画面</button><button class="btn quiet" id="hStop">途中で終わる</button></div>`;
      $('hNext').onclick=next; $('hFull').onclick=full;
      $('mon').querySelectorAll('.seg button').forEach(b=>b.onclick=()=>r.ref.child('meta/view').set(b.dataset.v));
      $('hStop').onclick=()=>{ if(confirm('途中で終わって、待機画面に戻りますか？')) r.ref.child('meta').update({phase:'lobby'}); };
      r.cells={};
    }
    const S=students(r), i=m.idx, done=S.filter(p=>ansOf(r,p,i)).length;
    $('hNo').textContent=`第${i+1}問 / ${m.qs.length}`;
    $('hTag').textContent=q.genre;
    $('hNext').textContent=m.phase==='ask'?'締め切る':m.phase==='closed'?'正解発表':i+1<m.qs.length?'次の問題へ':'結果を見る';
    drawTime($('hTime'),m);
    const stmts=q.long&&!q.combo&&view==='grid'?q.choices.map((c,k)=>`<div class="st${m.phase==='reveal'&&c.ok?' ok':''}"><b>${NUM[k]}</b><span>${c.html}</span></div>`).join(''):'';
    if(setHTML($('hQ'),imgOf(q.pic)+`<div class="qtext">${q.q}${stmts}${q.multi?'<div class="muted">あてはまるものをすべて選ぶ</div>':''}</div>`)) fit($('hQ').querySelector('.qtext'),$('hQ'),2.3);
    const right=S.filter(p=>isRight(q,ansOf(r,p,i))).length;
    const side=$('hSide');
    if(m.phase==='reveal'){
      if(setHTML(side,`<div class="right">正解 ${q.long&&!q.combo?rightNo(q):rightHTML(q)}</div><div><b>${S.length}人中 ${right}人が正解</b></div><div>${q.exps&&view==='choices'?'':q.explanation}</div>`)) fit(side,side.parentElement,1.35);
    }else{
      side.style.fontSize='';
      setHTML(side,`<div class="count"><b>${done}</b><small> / ${S.length}人 ${m.phase==='closed'?'回答（締切）':'回答ずみ'}</small></div>${m.phase==='ask'&&S.length&&done===S.length?'<div class="right">全員回答！</div>':''}`);
    }
    if(view==='grid') renderCells(r,q,S); else renderRows(r,q,S);
  }
  // 枠に入る大きさまで文字を小さくする（em は枠の文字の大きさに対して）
  function fit(el,box,em){
    const go=()=>{
      const cs=getComputedStyle(box), h=box.clientHeight-parseFloat(cs.paddingTop)-parseFloat(cs.paddingBottom);
      let s=em; el.style.maxHeight='none';
      const pic=box.querySelector('.qimg'), col=cs.flexDirection==='column';
      const room=()=>h-(pic&&col?pic.offsetHeight+16:0);
      for(;s>.8;s-=.08){ el.style.fontSize=s+'em'; if(el.scrollHeight<=room()+1) break; }
      el.style.maxHeight='';
    };
    go();
    box.querySelectorAll('img').forEach(im=>{ if(!im.complete) im.onload=go; });
  }

  /* ---------- 画面1：人数分に分割 ---------- */
  function layoutCells(n){
    const box=$('hCells'); if(!box||!n) return;
    const W=box.clientWidth, H=box.clientHeight; let best=null;
    for(let c=1;c<=n;c++){
      const rows=Math.ceil(n/c), u=Math.min(H/rows,W/c*.62), fill=n/(rows*c), v=u*fill*fill;  // 空きマスの少ない分け方を優先（16人なら4×4）
      if(!best||v>best.v) best={c,u,v};
    }
    box.style.gridTemplateColumns=`repeat(${best.c},minmax(0,1fr))`;
    box.classList.toggle('wide',W/best.c>H/Math.ceil(n/best.c)*1.45);
    box.style.gridAutoRows='minmax(0,1fr)';
    box.style.setProperty('--u',(best.u-8)+'px');
    for(const k in room.cells) room.cells[k].style.setProperty('--u',(best.u-8)+'px');
  }
  function renderCells(r,q,S){
    const box=$('hCells'), m=r.meta, i=m.idx;
    for(const p in r.cells) if(!S.includes(p)){ r.cells[p].remove(); delete r.cells[p]; }
    S.forEach(p=>{
      let el=r.cells[p];
      if(!el){ el=r.cells[p]=document.createElement('div'); box.appendChild(el); }
      const a=ansOf(r,p,i), rev=m.phase==='reveal', ok=rev&&isRight(q,a);
      const sc=scoreOf(r,p,rev?i:i-1);
      const cls=rev?(ok?'ok':a?'ng':'miss'):a?'done':m.phase==='closed'?'miss':'';
      const cn='cell '+cls+(r.conn[p]===true?'':' off');
      if(el.className!==cn) el.className=cn;
      const mk=rev&&a?`<div class="mk">${ok?'○':'×'}</div>`:`<div class="mk word">${a?'回答ずみ':rev||m.phase==='closed'?'未回答':'考え中'}</div>`;
      const pick=rev&&a&&!q.ox?picksOf(a).map(k=>NUM[k]).join('')+'　':'';
      setHTML(el,`<div class="nm">${esc(r.members[p].name)}</div>${mk}<div class="pt">${pick}<span>${sc.score}問正解</span>${sc.streak>=3?` <span>🔥${sc.streak}</span>`:''}</div>`);
    });
    layoutCells(S.length);
  }

  /* ---------- 画面2：選択肢と、選んだ人の名前 ---------- */
  function renderRows(r,q,S){
    const m=r.meta, i=m.idx, show=m.phase!=='ask', rev=m.phase==='reveal';
    const chip=p=>`<span class="chip${colorOf(r.members,p)}">${esc(r.members[p].name)}</span>`;
    let html=q.choices.map((c,k)=>{
      const who=show?S.filter(p=>{ const x=picksOf(ansOf(r,p,i)); return x&&x.includes(k); }):[];
      return `<div class="row${show?'':' wide'}${rev?(c.ok?' ok':' dim'):''}"><b>${q.ox?(k?'×':'○'):k+1}</b><div class="txt">${q.ox?(k?'まちがい':'正しい'):imgOf(c.html)}${rev&&q.exps?`<div class="exp">${q.exps[k]}</div>`:''}</div>`
        +(show?`<div class="who">${who.map(chip).join('')}</div><div class="n">${who.length}<small>人</small></div>`:'')+'</div>';
    }).join('');
    const yet=S.filter(p=>!ansOf(r,p,i));
    if(yet.length) html+=`<div class="row none"><div class="txt">${show?'未回答':'考え中'}</div><div class="who">${yet.map(chip).join('')}</div></div>`;
    const box=$('hRows');
    box.classList.toggle('many',q.choices.length>4);
    box.classList.toggle('combo',!!q.combo);
    if(setHTML(box,html)){
      box.style.fontSize='';
      // 名前が多くて枠からはみ出すときは、名前の文字を小さくする
      for(let s=1.15;s>=.6;s-=.09){ box.style.setProperty('--chip',s+'em'); if(box.scrollHeight<=box.clientHeight+1) break; }
      // それでもはみ出す長い記述は、全体の文字を小さくする
      for(let s=.95;s>=.6&&box.scrollHeight>box.clientHeight+1;s-=.05) box.style.fontSize=s+'em';
    }
  }

  /* ---------- 結果 ---------- */
  function renderFinal(r){
    const m=r.meta;
    if(mount(r,'end:'+m.round)){
      $('mon').innerHTML=`<div class="top"><span class="no">結果発表</span><span class="tag">${esc(QS.scopeLabel(m.genre))}</span><span class="code">コード <b>${esc(r.code)}</b></span></div>
        <div class="final"><div class="panelbox"><h2>🏆 ランキング</h2><div class="scroll" id="hRank"></div></div>
        <div class="panelbox"><h2>まちがいが多かった問題</h2><div class="scroll" id="hHard"></div></div></div>
        <div class="ctrl"><button class="btn main" id="hNext">もう一度（待機画面へ）</button><span class="sp"></span>${themeBtn()}<button class="btn quiet fs" id="hFull">全画面</button></div>`;
      $('hNext').onclick=next; $('hFull').onclick=full;
    }
    // 前の画面に出すのは上位10人まで。全員の順位は各自の画面に出る
    setHTML($('hRank'),ranking(r).slice(0,10).map(x=>`<div class="rank${x.rank<=3?' t':''}"><span class="p">${['🥇','🥈','🥉'][x.rank-1]||x.rank+'位'}</span><span class="nm">${esc(x.name)}</span><span>${x.score} / ${m.qs.length}</span></div>`).join('')+(students(r).length>10?'<div class="muted">11位からは自分の画面で確認できます</div>':''));
    const S=students(r);
    const hard=m.qs.map((id,i)=>{ const q=Q(id); return {q,i,n:S.filter(p=>q&&isRight(q,ansOf(r,p,i))).length}; })
      .filter(x=>x.q&&x.n<S.length).sort((a,b)=>a.n-b.n).slice(0,3);
    setHTML($('hHard'),hard.map(x=>`<div class="hard"><b>第${x.i+1}問　${S.length}人中 ${x.n}人が正解</b>${imgOf(x.q.pic)}<div>${x.q.q}</div><div class="right">正解 ${rightHTML(x.q)}</div></div>`).join('')||'<div>全員が全問正解！ 🎉</div>');
  }

  document.addEventListener('keydown',e=>{
    if(!room||room.render!==renderHost||e.repeat||/^(SELECT|INPUT|BUTTON)$/.test(e.target.tagName)&&e.key!=='ArrowRight'&&e.key!=='PageDown') return;
    if(e.target.tagName==='SELECT') return;
    if([' ','ArrowRight','PageDown','Enter'].includes(e.key)){ const b=$('hNext'); e.preventDefault(); if(b&&!b.disabled) next(); }
  });
  window.addEventListener('resize',()=>{
    if(!room||room.render!==renderHost||!/^game/.test(room.mount||'')) return;
    room.mount=null; renderHost();
  });

  /* ================= 生徒 ================= */
  async function join(code,name){
    const m=me(), meta=await readMeta(code);
    if(meta.kick&&meta.kick[m.pid]) throw new Error('この授業には参加できません。先生に聞いてね');
    const mem=(await getDb().ref(ROOT+'/'+code+'/members').once('value')).val()||{};
    if(!mem[m.pid]&&Object.keys(mem).length>=MAX_STUDENTS) throw new Error('満員です（最大'+MAX_STUDENTS+'人）');
    const res=await QS.loadAll(), bad=res.find(x=>x.status==='rejected');
    if(bad) throw bad.reason;
    closeRoom();
    const r=room=newRoom(code);
    Object.assign(r,{me:m,name,ans:{},ansRound:null,sel:[],selKey:'',render:renderStudent});
    history.replaceState(null,'',location.pathname+location.search+'#'+code);
    await r.ref.child('members/'+m.pid).set({name,joined:(mem[m.pid]&&mem[m.pid].joined)||serverNow()});
    if(room!==r) return;
    app.innerHTML='<div class="page" id="stu"></div>';
    const connRef=r.ref.child('conn/'+m.pid);
    listen(r,getDb().ref('.info/connected'),s=>{ if(s.val()!==true) return; connRef.onDisconnect().set(TS()); connRef.set(true); });
    listen(r,r.ref.child('meta'),s=>{
      const meta=s.val();
      if(!meta||meta.phase==='bye'){ home('','授業は終わりました。おつかれさま！'); return; }
      if(meta.kick&&meta.kick[m.pid]){ connRef.onDisconnect().cancel(); connRef.set(TS()); home('','ルームから外れました'); return; }
      r.meta=meta;
      if(meta.round&&r.ansRound!==meta.round){
        if(r.ansOff) r.ansOff();
        r.ansRound=meta.round; r.ans={}; r.logged=false;
        // 前の画面と同じ色を自分の名前にも付ける
        r.ref.child('members').once('value').then(x=>{ r.color=colorOf(x.val()||{},m.pid); if(room===r) renderStudent(); }).catch(()=>{});
        const ref=r.ref.child('ans_'+meta.round+'/'+m.pid);
        const cb=s2=>{ r.ans=s2.val()||{}; renderStudent(); };
        r.ansOff=()=>ref.off('value',cb);
        ref.on('value',cb);
      }
      if(meta.phase!=='lobby') preload(r,(meta.idx|0)+1);
      renderStudent();
    });
    r.offs.push(()=>{ if(r.ansOff) r.ansOff(); });
    r.tick=setInterval(()=>{
      const mt=r.meta; if(room!==r||!mt||mt.phase!=='ask') return;
      const left=mt.startAt-serverNow();
      if(left>0){ const c=$('sReady'); if(c) c.textContent=Math.ceil(left/1000); return; }
      drawTime($('sTime'),mt);
      const open=canAnswer(mt);
      if(r.open!==open){ r.open=open; renderStudent(); }
    },100);
  }
  const canAnswer=m=>m.phase==='ask'&&serverNow()>=m.startAt&&(!m.limit||serverNow()-m.startAt<m.limit*1000);
  function send(picked){
    const r=room, m=r.meta, i=m.idx, q=Q(m.qs[i]);
    if(!canAnswer(m)||!picked.length) return;
    const a={c:picked.slice().sort().join(''),t:Math.max(0,Math.round(serverNow()-m.startAt))};
    r.ref.child('ans_'+m.round+'/'+r.me.pid+'/'+i).set(a).catch(e=>{ console.warn('[CLASS]',e); toast('回答を送れませんでした。もう一度押してね'); });
    if(!m.log) return;
    const lg=logRef(r,m.round).child('p/'+r.me.pid);
    if(!r.logged){ r.logged=true; lg.update({uid:r.me.uid,name:r.name}).catch(logErr); }
    lg.child('a/'+i).set({q:m.qs[i],ok:isRight(q,a)?1:0,t:a.t,c:a.c}).catch(logErr);
  }
  function renderStudent(){
    const r=room, m=r&&r.meta, box=$('stu'); if(!m||!box) return;
    r.open=canAnswer(m);  // 今の表示の状態。端末の時計が遅れていて出題前と判断したときも、時間になれば tick が描き直す
    const i=m.idx|0, inGame=['ask','closed','reveal'].includes(m.phase);
    const upto=m.phase==='reveal'?i+1:i;
    const got=inGame?m.qs.slice(0,upto).filter((id,k)=>isRight(Q(id),r.ans[k])).length:0;
    const head=`<div class="shead"><span class="nm"><span class="chip${r.color||''}">${esc(r.name)}</span></span>${online?'':'<span class="net">再接続中…</span>'}${inGame?`<span>${i+1}/${m.qs.length}問目</span><span>${got}問正解</span>`:`<span>コード ${esc(r.code)}</span>`}${themeBtn('mini')}</div>`;
    if(m.phase==='lobby'){ setHTML(box,head+`<div class="wait"><div class="big">参加できました！</div><div>前の画面を見て、始まるのを待ってね</div></div>`); return; }
    if(m.phase==='end'){ renderStudentEnd(r,box,head); return; }
    if(m.phase==='ask'&&serverNow()<m.startAt){ setHTML(box,head+'<div class="wait"><div>まもなくスタート</div><div class="num" id="sReady"></div></div>'); return; }
    const q=Q(m.qs[i]), a=r.ans[i]||null, open=canAnswer(m), rev=m.phase==='reveal', sent=picksOf(a);
    const key=m.round+'-'+i;
    if(r.selKey!==key){ r.selKey=key; r.sel=sent||[]; }
    const mine=q.multi&&open?r.sel:(sent||[]);
    const same=sent&&sent.join('')===r.sel.slice().sort().join('');
    const choices=q.choices.map((c,k)=>{
      const on=mine.includes(k);
      return `<button class="sc${rev?(c.ok?' ok':on?' ng':''):on?' sel':''}" data-i="${k}" aria-pressed="${on}" ${open?'':'disabled'}>${q.ox?'':`<b>${k+1}</b>`}<span>${imgOf(c.html)}${rev&&q.exps?`<div class="exp">${q.exps[k]}</div>`:''}</span></button>`;
    }).join('');
    let foot;
    if(rev){
      const ok=isRight(q,a);
      foot=`<div class="result ${ok?'ok':'ng'}"><b class="mark">${ok?'○ 正解！':a?'× 残念':'未回答'}</b>${ok?'':`<div><b>正解 ${q.long&&!q.combo?rightNo(q):rightHTML(q)}</b></div>`}<div>${q.exps?'解説は、それぞれの記述の下にあります':q.explanation}</div></div>`;
    }else if(!open) foot='<div class="status">締切！ 前の画面に注目</div>';
    else foot=(q.multi?`<button class="btn main" id="sDecide" ${!r.sel.length||same?'disabled':''}>${sent?'この答えに変える':'決定'}</button>`:'')
      +(sent?'<div class="status">送りました。締切までは変えられます</div>':`<div class="muted" style="text-align:center">${q.multi?'あてはまるものをすべて選んで「決定」':'答えを1つ選んでね'}</div>`);
    const changed=setHTML(box,head+`<div class="time" id="sTime"><i></i></div><div class="sq">${imgOf(q.pic)}<div>${q.q}</div></div>
      <div class="schoices${q.ci?' imgs':''}${q.ox?' ox':''}${q.combo?' combo':''}">${choices}</div>${foot}`);
    drawTime($('sTime'),m);
    if(!changed) return;
    box.querySelectorAll('.sc').forEach(b=>b.onclick=()=>{
      const k=+b.dataset.i;
      if(!q.multi){ if(!(sent&&sent[0]===k)) send([k]); return; }
      r.sel=r.sel.includes(k)?r.sel.filter(x=>x!==k):r.sel.concat(k);
      renderStudent();
    });
    if($('sDecide')) $('sDecide').onclick=()=>send(r.sel);
    if(r.scrolled!==key+m.phase){  // 新しい問題は上から、正解発表は解説が見えるところまで
      r.scrolled=key+m.phase;
      if(rev) box.querySelector('.result').scrollIntoView({block:'nearest',behavior:'smooth'}); else if(m.phase==='ask') scrollTo(0,0);
    }
  }
  function renderStudentEnd(r,box,head){
    const m=r.meta, f=(m.final||{})[r.me.pid];
    const wrong=m.qs.map((id,i)=>({q:Q(id),i})).filter(x=>x.q&&!isRight(x.q,r.ans[x.i]));
    const score=m.qs.length-wrong.length;
    if(setHTML(box,head+`<div class="card" style="text-align:center"><div class="sq">${m.qs.length}問中 ${score}問正解</div>${f?`<div class="wait"><div class="big">${f[0]}位</div></div>`:''}</div>
      <div class="card"><h2>${wrong.length?'まちがえた問題':'全問正解！ 🎉'}</h2>${wrong.map(x=>`<div class="rev"><b>第${x.i+1}問</b>${imgOf(x.q.pic)}<div>${x.q.q}</div><div><b>正解 ${rightHTML(x.q)}</b></div><div class="muted">${x.q.explanation}</div></div>`).join('')}</div>`)) scrollTo(0,0);
  }

  /* ================= 起動 ================= */
  LB.init('chembasics',{loginLead:'授業モードはログイン（無料）すると参加できます。'});
  QS.loadAll();
  const hash=/^#(host-)?(\d{4})$/.exec(location.hash);
  const start=()=>LB.requireLogin(()=>{
    getDb();
    if(hash&&hash[1]) resumeHost(hash[2]).catch(e=>home('',(e&&e.message)||'通信できませんでした'));
    else home(hash?hash[2]:'');
  },'授業モードはログイン（無料）すると参加できます。');
  $('loginBtn').onclick=start;
  start();
})();
