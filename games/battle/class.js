/* ================= 授業モード（先生が進行・教室のモニターに映す） 2026-12-27 =================
   オンライン対戦（battle.js）との違い：各自のペースではなく、全員が同じ問題を同時に解く。先生が
   「締切 → 正解発表 → 次の問題」と進める。問題データは battle.js の RB.questions を使う（写しは作らない）。

   先生の画面（モニター）は2つを切り替えられる：
     grid    … 人数分に分割し、正解発表で一斉に ○／× を出す
     choices … 選択肢を並べ、締切のあと誰がどれを選んだかを出す
   遊び方（meta.style）は4つ：
     ''     全員で解く。正解数で順位を決める
     speed  スピード：全員が答え、正解した人の中で早い順に SPEED_PTS の点が入る
     sum    正解した人数の勝負（チーム戦だけ）：制限時間まで全員が答え、正解した人の数がチームの得点になる。
            ミスが dobon 回になった人は、それまでの得点が没収され、そのあとの問題に参加できない。時間切れもミスに数える
     buzz   早押し：全員がいつでも選択肢を押せる（1問に1回）。押した速さの順に正誤を見て、最初の正解者が1点。
            win 点を先に取れば勝ち。正解が出るまで続き、正解発表のボタンはなく、正解した瞬間に○を出す。
            ミスが dobon 回になった人は、そのあとの問題に参加できない（ドボン）
   URL： class.html#1234 … 生徒として参加（QRコードの中身）
         class.html#host-1234 … そのルームを作った先生の画面（再読み込み・スマホでの遠隔操作用）
         ?demo=1 … 同じアカウントでもタブごとに別の生徒になる（動作確認用）

   Firebase は対戦と同じ mpRooms/{code} を使う。ルールは battle.js 冒頭。
   ルームを作れるのは管理者だけ（画面では RB.isAdmin()、サーバーでは 2026-12-27 のルールで防ぐ）。
     meta    {mode:'class', status:'class', host(uid), hostName, genre, created, log, round, phase, view,
              qs:[問題ID], idx, startAt, limit(秒・0はなし), kick:{pid:外した時刻}, final:{pid:[順位,正解数か得点,ドボンなら1]},
              pace(正解発表から次の問題までの秒・0は先生が進める), revAt(正解発表の時刻), hold(自動で進むのを止めている),
              review(全問解いてから最後に答え合わせ), rv(その答え合わせ中。idx は1問目に戻る),
              style, win(早押しの勝利得点), dobon(0はなし), tot:{pid:得点}, got:{pid:この問題の得点}, miss:{pid:ミスの合計},
              out:{pid:true}(この問題で間違えた人), last:{pid,name}(この問題の正解者),
              lost:{pid:得点}(sum でこの問題でドボンになり、没収された得点。0もある)}
             phase … lobby 待機 / ready 1問目の前のカウントダウン / ask 回答中 / closed 締切 / check 全問おわり / reveal 正解発表 / end 結果 / bye 解散
             status を 'wait' にしないので、対戦の「開設中のルーム」には出ない
     members/{pid} {name, joined, back(最後に参加を押した時刻。外したあとなら先生の画面が kick を消し、部屋に戻れる)}   conn/{pid} true か 切断時刻
     ans_{round}/{pid}/{idx} {c:選んだ番号を並べた文字列（例 "02"）, t:出題からのms}
   記録は対戦と同じ mpLog（管理画面の「対戦記録」に出る）。a/{i} に選んだ選択肢 c も残す */
(function(){
  const ROOT='mpRooms', LOG='mpLog', ROOM_TTL=3*3600*1000;
  const MAX_STUDENTS=50;       // 1ルームの生徒の上限
  const READY_MS=3000;         // 1問目の前のカウントダウン
  const GRACE_MS=800;          // 時間切れのあと、締め切るまでの余裕（通信の遅れの分）
  const NAME_KEY='classNames_v1', SET_KEY='classSettings_v1';
  const N_OPTS=[5,10,15,20], LIMIT_OPTS=[0,10,15,20,30,45,60,90,120,180];
  /* 次の問題へ：秒を選ぶと、締切 → 正解発表 → 次の問題と自動で進む（正解発表の秒数）。0 は先生がボタンで進める。
     自動のときも、全員が答えたら締め切るのは、選び直しのない「スピード」だけ（2026-12-27 先生：締切は制限時間） */
  const PACE_OPTS=[2,3,5,8,12,0];
  const PACE=3, KY_PACE=5;      // 最初の秒数。共通テストセットは解説が長いので長め
  const ALL_WAIT=300;           // 全員が答えてから締め切るまで
  const KY_LIMIT=60;            // 共通テストセットの最初の制限時間（クエストと同じ1問60秒）
  // スピードの配点：マリオカート8 デラックスの順位ごとの点。13番目からも、正解なら1点
  const SPEED_PTS=[15,12,10,9,8,7,6,5,4,3,2,1];
  const STYLES=[['','全員で解く'],['speed','スピード（早い正解ほど高得点）'],['sum','チーム戦：正解した人数が得点'],['buzz','早押し（最初の正解者が得点）']];
  const DOBON_OPTS=[0,1,2,3,5];
  const BUZZ_WAIT=250;         // 早押しで、回答が届いてから、通信の遅れで後から届く早い回答を待つ時間
  const SUM_SET={sN:10,sDobon:3}, SUM_TEAMS=2;  // 正解した人数の勝負の最初の設定（2026-12-28 先生：10問・3回でドボン）
  const WIN=3, WIN_OPTS=[1,2,3,4,5,7,10,15,20];  // 早押しの勝利得点：先にこの数だけ正解した人（チーム戦はチームの合計）の勝ち
  const BUZZ_N=[40,150];       // 早押しで用意する問題数の下限と上限。勝者が決まったところで終わる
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
  /* 時刻は先生の画面にそろえる。サーバーとの時差（offset）は、読み込み中で重い端末だと数秒ずれることがあり、
     各端末が自分で開始時刻を判断すると、モニターのカウント中にスマホへ問題が出ていた（2026-12-28）。
     - 問題を出す合図は先生の画面だけが送る（ready → ask）。届くまでスマホには出ない
     - 生徒の端末は、合図に書かれた時刻と届いた時刻の差を時差に使う（room.sync）。通信の遅れが一番小さいものを採る */
  const serverNow=()=>Date.now()+(room&&room.sync!=null?room.sync:offset);
  const syncTo=(r,at)=>{ const d=at-Date.now(); r.sync=r.sync==null?d:Math.max(r.sync,d); };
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
  // ラウンドごとの回答を読む（先生は全員分、生徒は自分の分だけ）
  function watchRound(r,sub,render){
    const ref=r.ref.child('ans_'+r.meta.round+sub), cb=s=>{ r.ans=s.val()||{}; render(); };
    ref.on('value',cb); return ()=>ref.off('value',cb);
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

  /* ---------- 早押し・スピード ---------- */
  // 最後にまとめて答え合わせ：ask を全問くり返す → check → reveal を1問目から順に → end
  const REVIEWS=[['','1問ごと'],['last','全問のあとにまとめて']];
  const secret=m=>!!m.review&&!m.rv;  // 答え合わせの前なので、正誤の分かるもの（正解数・得点）を出さない
  const isBuzz=m=>m.style==='buzz', isSum=m=>m.style==='sum', hasMiss=m=>isBuzz(m)||isSum(m), hasPts=m=>!!m.style;
  const totOf=(m,p)=>(m.tot||{})[p]||0, missOf=(m,p)=>(m.miss||{})[p]||0;
  const isDead=(m,p)=>hasMiss(m)&&m.dobon>0&&missOf(m,p)>=m.dobon;
  const lostOf=(m,p)=>(m.lost||{})[p];  // この問題でドボンになった人だけ値がある
  const wasDead=(m,p)=>isDead(m,p)&&lostOf(m,p)==null;  // 前の問題までにドボンになった人
  const canTry=(m,p)=>!isDead(m,p)&&!(m.out||{})[p];
  const plus=(o,p,n)=>Object.assign({},o,{[p]:((o||{})[p]||0)+n});
  const winOf=m=>m.win||WIN;
  // 早押しの勝者 {pid} か {team}。まだなら null。生徒の画面でも使うので、外した人は meta.kick で除く
  function winner(m){
    if(!isBuzz(m)) return null;
    const sum={};
    for(const p in m.tot||{}){
      if((m.kick||{})[p]) continue;
      if(!m.teams){ if(m.tot[p]>=winOf(m)) return {pid:p}; continue; }
      const k=teamOf(m,p); if(k!=null&&(sum[k]=(sum[k]||0)+m.tot[p])>=winOf(m)) return {team:k};
    }
    return null;
  }
  // 画面いっぱいの○。同じ問題では1回だけ出す
  function bigMark(r){
    const m=r.meta, key=m.round+'-'+m.idx; if(r.marked===key) return;
    r.marked=key;
    const el=document.createElement('div'); el.className='bigmark'; el.textContent='○'; el.setAttribute('aria-hidden','true');
    document.body.appendChild(el); setTimeout(()=>el.remove(),1300);
  }
  const missText=(m,p)=>m.dobon?`ミス${missOf(m,p)}/${m.dobon}`:`ミス${missOf(m,p)}`;

  /* ---------- チーム戦 ----------
     meta.teams チーム数（0・なしは個人戦）  meta.team {pid:0から}  meta.skill {pid:{s,n}} これまでの順位の良さ（1が1位・0が最下位の合計と回数）
     チームの得点は、人数に関係なく、全員が取った点の合計（2026-12-28 先生）。色は class.html の .t0〜.t15 */
  const TEAMS=['赤','青','緑','黄','紫','橙','桃','水色','茶','黄緑','紺','灰','えんじ','青緑','黒','白'];
  const teamName=k=>TEAMS[k]+'チーム';
  const teamOf=(m,p)=>{ const k=m.teams?(m.team||{})[p]:null; return k>=0&&k<m.teams?k:null; };
  const mark=(m,p)=>{ const k=teamOf(m,p); return k==null?'':`<i class="tk t${k}"></i>`; };
  // 強い順に並べて、折り返しながら配る（1→2→3→3→2→1…）。記録のない人は真ん中とみなす
  function splitTeams(r,n){
    const sk=r.meta.skill||{}, v=p=>sk[p]&&sk[p].n?sk[p].s/sk[p].n:.5, rnd={}, team={};
    const S=students(r); S.forEach(p=>rnd[p]=Math.random());
    S.sort((a,b)=>v(b)-v(a)||rnd[a]-rnd[b]).forEach((p,i)=>{ const x=i%(n*2); team[p]=x<n?x:n*2-1-x; });
    return team;
  }
  // まだチームのない人（あとから来た人）を、人数の少ないチームに入れる
  function fillTeams(r){
    const m=r.meta, team=Object.assign({},m.team); if(!m.teams) return null;
    const S=students(r), size=Array(m.teams).fill(0), rest=[];
    S.forEach(p=>{ const k=teamOf(m,p); if(k==null) rest.push(p); else size[k]++; });
    rest.forEach(p=>{ const k=size.indexOf(Math.min(...size)); team[p]=k; size[k]++; });
    return rest.length?team:null;
  }
  function teamTick(r){
    if(r.filling) return; const team=fillTeams(r); if(!team) return;
    r.filling=true;
    const add=Object.fromEntries(Object.entries(team).filter(([p])=>teamOf(r.meta,p)==null).map(([p,k])=>[p,k]));
    r.ref.child('meta/team').update(add).catch(logErr).then(()=>{ r.filling=false; });
  }
  // チームの得点。強い順に並べて rank を付ける。gain はこの問題で入った点
  function teamScores(r){
    const m=r.meta, i=m.idx, q=Q((m.qs||[])[i]), rev=m.phase==='reveal', done=rev||m.phase==='end';
    const L=[...Array(m.teams)].map((_,k)=>({k,n:0,sum:0,gain:0,lost:0}));
    students(r).forEach(p=>{
      const t=L[teamOf(m,p)]; if(!t) return;
      t.n++; t.sum+=secret(m)?0:hasPts(m)?totOf(m,p):scoreOf(r,p,done?i:i-1).score;
      if(rev) t.lost+=lostOf(m,p)||0;
      if(rev) t.gain+=hasPts(m)?(m.got||{})[p]||0:isRight(q,ansOf(r,p,i))?1:0;
    });
    const T=L.filter(t=>t.n);
    T.forEach(t=>{ t.val=t.sum; t.text=t.sum+'点'; });
    const S=T.slice().sort((a,b)=>b.val-a.val);
    S.forEach((t,j)=>{ t.rank=j&&S[j-1].val===t.val?S[j-1].rank:j+1; });
    return {list:T,order:S};
  }
  const many=(el,n)=>{ el.style.setProperty('--n',Math.min(n,8)); el.classList.toggle('many',n>4); };  // 5チームからは小さくして並べる
  const teamBar=r=>{
    const {list}=teamScores(r), top=Math.max(...list.map(t=>t.val),0);
    return list.map(t=>`<div class="team t${t.k}" style="--w:${top?Math.round(t.val/top*100):0}%"><b>${t.rank===1&&top?'👑':''}${TEAMS[t.k]}</b><span>${t.text}</span>${t.gain?`<em>+${t.gain}</em>`:''}${t.lost?`<em>💥−${t.lost}</em>`:''}</div>`).join('');
  };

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
    listen(r,r.ref.child('members'),s=>{ r.members=s.val()||{}; readmit(r); renderHost(); });
    listen(r,r.ref.child('conn'),s=>{ r.conn=s.val()||{}; renderHost(); });
    listen(r,r.ref.child('meta'),s=>{
      const meta=s.val();
      if(!meta||meta.phase==='bye'){ home('','ルームを閉じました'); return; }
      const stage=[meta.round,meta.idx,meta.phase].join();
      if(r.stage!==stage){ r.stage=stage; r.changed=Date.now(); r.allAt=0; }
      r.meta=meta;
      if(meta.round&&r.ansRound!==meta.round){
        if(r.ansOff) r.ansOff();
        r.ansRound=meta.round; r.ans={};
        r.ansOff=watchRound(r,'',renderHost);
      }
      readmit(r);
      if(meta.phase==='ask'||meta.phase==='reveal') preload(r,(meta.idx|0)+1);
      renderHost();
    });
    r.offs.push(()=>{ if(r.ansOff) r.ansOff(); });
    r.tick=setInterval(hostTick,100);
  }
  // 参加順の生徒（外した人は除く）
  function readmit(r){
    const kick=(r.meta&&r.meta.kick)||{};
    for(const p in kick){
      const back=(r.members[p]||{}).back||0, at=kick[p]===true?0:kick[p];
      if(back>at) r.ref.child('meta/kick/'+p).remove().catch(logErr);
    }
  }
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
      const c=typeof changes==='function'?changes(m):changes;
      return c?Object.assign(m,c):undefined;
    },undefined,false).catch(e=>{ console.warn('[CLASS]',e); toast('通信できませんでした。もう一度押してください'); });
  }
  const CLEAR={revAt:null,hold:null,got:null,out:null,last:null,lost:null};  // 1問ごとに消すもの
  function begin(){
    const r=room, set=load(SET_KEY,{});
    const genre=$('sScope').value, n=+$('sN').value, limit=+$('sLimit').value;
    if(!genre) return;
    const pace=+$('sPace').value, style=$('sStyle').value, review=['buzz','sum'].includes(style)?'':$('sReview').value, dobon=+$('sDobon').value, win=+$('sWin').value;
    save(SET_KEY,Object.assign(set,{field:$('sField').value,genre,n,style,dobon,win},['buzz','sum'].includes(style)?{}:{review},KY.isKyotsu(genre)?{limitKy:limit,paceKy:pace,calc:$('sCalc').value}:{limit,pace}));
    let qs=QS.buildPool(genre);
    // 早押しは、必ず勝者が決まる数（人数かチーム数 ×（勝利得点−1）＋1）を目安に用意する
    const sides=r.meta.teams||students(r).length, need=style==='buzz'?Math.min(BUZZ_N[1],Math.max(BUZZ_N[0],sides*(win-1)+1)):n;
    if(style==='buzz'){ while(qs.length&&qs.length<need) qs=qs.concat(QS.buildPool(genre)); }  // 問題の少ない単元は、もう一周する
    qs=qs.slice(0,need);
    const round=(r.meta.round|0)+1;
    const players={}; students(r).forEach(p=>players[p]=r.members[p].name);
    const team=fillTeams(r)||r.meta.team||null;
    qs.slice(0,2).forEach(id=>QS.preload(Q(id)));
    step(Object.assign({phase:'ready',round,qs,idx:0,genre,limit,sentAt:serverNow(),startAt:serverNow()+READY_MS,final:null,finalT:null,team,style,dobon,win,pace,review,rv:null,tot:null,miss:null},CLEAR,
      style==='buzz'?{view:'choices'}:{})).then(()=>{
      logRef(r,round).child('start').set({at:TS(),genre,players,mode:'class',style,team:r.meta.teams?team:null}).catch(logErr);
    });
  }
  function next(){
    const r=room, m=r&&r.meta; if(!m) return;
    if(Date.now()-r.pressed<500) return;  // 二度押しで段階を飛ばさない
    if(m.pace&&['ask','closed'].includes(m.phase)&&Date.now()-(r.changed||0)<700) return;  // 自動で切り替わった直後の操作は、前の画面へのものとみなす
    r.pressed=Date.now();
    if(m.phase==='lobby') begin();
    else if(m.phase==='ask') finish(r);
    else if(m.phase==='closed') step(x=>reveal(r,x));
    else if(m.phase==='check') step(x=>showAnswer(r,x,0));
    else if(m.phase==='reveal') goNext(r);
    else if(m.phase==='end') step({phase:'lobby'});
  }
  const askNext=r=>Object.assign({phase:'ask',idx:r.meta.idx+1,startAt:serverNow()},CLEAR);
  // まとめて答え合わせのとき、i 問目の正解発表を出す
  const showAnswer=(r,m,i)=>Object.assign({},CLEAR,{idx:i,rv:true},reveal(r,Object.assign({},m,{idx:i})));
  function goNext(r){
    if(hasNext(r)) return step(r.meta.rv?x=>showAnswer(r,x,x.idx+1):askNext(r));
    const final={}, R=ranking(r), skill=Object.assign({},r.meta.skill);
    R.forEach(x=>{
      final[x.pid]=[x.rank,x.score,x.dead?1:0];
      const o=skill[x.pid]||{s:0,n:0};
      if(R.length>1) skill[x.pid]={s:o.s+1-(x.rank-1)/(R.length-1),n:o.n+1};  // 次のチーム分けに使う
    });
    const finalT=r.meta.teams?Object.fromEntries(teamScores(r).order.map(t=>['t'+t.k,[t.rank,t.text]])):null;
    return step({phase:'end',final,finalT,skill});
  }
  // 正解発表の段階へ。スピードはここで得点をつける
  const reveal=(r,m)=>Object.assign({phase:'reveal',revAt:serverNow()},m.style==='speed'?speedPoints(r,m):isSum(m)?sumPoints(r,m):{});
  // 回答を締め切る。自動で進めるときは、そのまま正解発表まで進む
  const finish=r=>step(secret(r.meta)?(hasNext(r)?askNext(r):{phase:'check'}):r.meta.pace||isBuzz(r.meta)?x=>reveal(r,x):{phase:'closed'});
  // 早押しは、勝者が決まるか全員がドボンになったら、残りの問題は出さない
  function hasNext(r){ const m=r.meta, S=students(r); return m.idx+1<m.qs.length&&!winner(m)&&!(S.length&&S.every(p=>isDead(m,p))); }
  // 正解した人を早い順に並べて点をつける。同じ時刻なら同じ順位
  function speedOrder(r,i=r.meta.idx){
    const q=Q(r.meta.qs[i]);
    const list=students(r).map(pid=>({pid,a:ansOf(r,pid,i)})).filter(x=>isRight(q,x.a)).map(x=>({pid:x.pid,t:x.a.t||0})).sort((a,b)=>a.t-b.t);
    list.forEach((x,k)=>{ x.rank=k&&list[k-1].t===x.t?list[k-1].rank:k+1; x.pts=SPEED_PTS[x.rank-1]||1; });
    return list;
  }
  function speedPoints(r,m){
    const got={}; let tot=m.tot||{};
    speedOrder(r,m.idx).forEach(x=>{ got[x.pid]=x.pts; tot=plus(tot,x.pid,x.pts); });
    return {got,tot};
  }
  // 未回答もミスに数える（2026-12-28 先生）。ただし、通信が切れている人と、この問題の途中で参加した人は数えない
  // 正解した人は1点。ミスが dobon 回になった人は、持っている得点が0になる（チームの合計からも引かれる）
  function sumPoints(r,m){
    const q=Q(m.qs[m.idx]), got={}, lost={}, out={}; let tot=m.tot||{}, miss=m.miss||{};
    students(r).filter(p=>!isDead(m,p)&&(ansOf(r,p,m.idx)||r.conn[p]===true&&(r.members[p].joined||0)<=m.startAt)).forEach(p=>{
      if(isRight(q,ansOf(r,p,m.idx))){ got[p]=1; tot=plus(tot,p,1); return; }
      out[p]=true; miss=plus(miss,p,1);
      if(m.dobon&&miss[p]>=m.dobon){ lost[p]=tot[p]||0; tot=Object.assign({},tot,{[p]:0}); }
    });
    return {got,tot,miss,lost,out};
  }
  // 早押しで答えた人を、押した速さの順に並べる
  function pressOrder(r){
    const i=r.meta.idx, t=p=>ansOf(r,p,i).t||0;
    return students(r).filter(p=>ansOf(r,p,i)).sort((a,b)=>t(a)-t(b)||a.localeCompare(b));
  }
  // 早押しの判定。先生の画面が、押した速さの順に正誤を見る。まだ判定していない回答があるあいだは true
  function buzzTick(r){
    const m=r.meta, q=Q(m.qs[m.idx]), S=students(r);
    if(r.busy) return true;
    const go=f=>{ r.busy=true; step(f).then(()=>{ r.busy=false; }); return true; };
    const wait=pressOrder(r).filter(p=>canTry(m,p)), key=m.round+'-'+m.idx;
    if(!wait.length){
      r.qKey=null;
      // 答えられる人がいなくなった（だれかが間違えたあとは、通信が切れている人を待たない）
      const rest=S.filter(p=>canTry(m,p));
      return S.length&&!rest.some(p=>!m.out||r.conn[p]===true)?go(x=>reveal(r,x)):false;
    }
    if(r.qKey!==key){ r.qKey=key; r.qAt=Date.now(); }
    if(Date.now()-r.qAt<BUZZ_WAIT) return true;
    r.qKey=null;
    const k=wait.findIndex(p=>isRight(q,ansOf(r,p,m.idx))), win=wait[k], ng=k<0?wait:wait.slice(0,k);
    return go(x=>{
      const out=Object.assign({},x.out); let miss=x.miss||{};
      ng.forEach(p=>{ if(!out[p]){ out[p]=true; miss=plus(miss,p,1); } });
      return Object.assign({out,miss},win?{phase:'reveal',revAt:serverNow(),last:{pid:win,name:r.members[win].name},got:{[win]:1},tot:plus(x.tot,win,1)}:{});
    });
  }
  function hostTick(){
    const r=room, m=r&&r.meta; if(!m) return;
    if(m.teams) teamTick(r);
    if(m.phase==='reveal'&&m.pace){ autoNext(r); return; }
    const left=m.startAt-serverNow();
    if(m.phase==='ready'){
      const c=$('hReady'); if(c) c.textContent=Math.max(1,Math.ceil(left/1000));
      if(left<=0&&!r.busy){ r.busy=true; step(()=>({phase:'ask',startAt:serverNow()})).then(()=>{ r.busy=false; }); }
      return;
    }
    if(m.phase!=='ask') return;
    drawTime($('hTime'),m);
    if(isBuzz(m)&&buzzTick(r)) return;
    // 自動で締め切るのは時間切れのときだけ。全員が答えても、選び直せるように先生が締め切るまで待つ（2026-12-27 先生）
    let over=m.limit&&-left>=m.limit*1000+GRACE_MS;
    if(m.pace&&m.style==='speed'){
      if(!allIn(r)) r.allAt=0; else if(!r.allAt) r.allAt=Date.now(); else if(Date.now()-r.allAt>=ALL_WAIT) over=true;
    }
    if(over&&r.closing!==m.round+'-'+m.idx){
      const key=r.closing=m.round+'-'+m.idx;
      finish(r).then(()=>{ if(r.meta.phase==='ask'&&r.closing===key) r.closing=false; });
    }
  }
  // 全員が答えたか（通信が切れている人は待たない）
  function allIn(r){ const S=students(r).filter(p=>r.conn[p]===true); return S.length>0&&S.every(p=>ansOf(r,p,r.meta.idx)); }
  const nextText=(r,m)=>(hasNext(r)?'次の問題へ':'結果を見る')+(m.pace&&!m.hold&&m.revAt?' '+Math.max(0,Math.ceil((m.revAt+m.pace*1000-serverNow())/1000)):'');
  function autoNext(r){
    const m=r.meta, b=$('hNext'); if(b) b.textContent=nextText(r,m);
    if(r.busy||m.hold||!m.revAt||serverNow()<m.revAt+m.pace*1000) return;
    r.busy=true; goNext(r).then(()=>{ r.busy=false; });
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
  // スピードは得点順。早押しは得点順で、同じならミスの少ない順。ドボンした人は、残った人のうしろ
  function ranking(r){
    const m=r.meta, qs=m.qs.map(Q);
    const list=students(r).map(pid=>{
      let score=0,t=0;
      qs.forEach((q,i)=>{ const a=ansOf(r,pid,i); if(q&&isRight(q,a)){ score++; t+=a.t||0; } });
      if(hasPts(m)) score=totOf(m,pid);
      if(isBuzz(m)) t=missOf(m,pid);
      return {pid,name:r.members[pid].name,score,t,dead:isDead(m,pid)};
    }).sort((a,b)=>a.dead-b.dead||b.score-a.score||a.t-b.t);
    list.forEach((x,i)=>{ const y=list[i-1]; x.rank=y&&y.dead===x.dead&&y.score===x.score&&y.t===x.t?list[i-1].rank:i+1; });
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
    if(m.phase==='check') return renderCheck(r);
    if(m.phase==='ready'){
      if(mount(r,'ready')) $('mon').innerHTML=`<div class="ready"><div>${esc(QS.scopeLabel(m.genre))}　${isBuzz(m)?'':`全${m.qs.length}問`}</div>${m.style?`<div class="rule">${ruleText(m)}</div>`:''}<div class="num" id="hReady"></div></div>`;
      return;
    }
    renderGame(r);
  }
  const ruleText=m=>isBuzz(m)
    ? `🔔 早押し：わかったら選択肢を押す（1問に1回）。最初の正解者が1点、${winOf(m)}点先取で勝ち${m.dobon?`、ミス${m.dobon}回でドボン`:''}`
    : isSum(m)?`👥 正解した人の数が、チームの得点。${m.limit?'制限時間':'締切'}まで選び直せる${m.dobon?`。ミス（時間切れも）${m.dobon}回でドボン、得点は没収`:''}`
    : '⚡ スピード：早く正解した人から 15・12・10・9・8…点（選び直しなし）';
  function renderCheck(r){
    const m=r.meta;
    if(!mount(r,'check')) return;
    $('mon').innerHTML=`<div class="ready"><div>${m.qs.length}問おわり！</div><div class="rule">1問目から答え合わせをします</div></div>
      <div class="ctrl"><button class="btn main" id="hNext">答え合わせを始める</button><span class="sp"></span>${themeBtn()}<button class="btn quiet fs" id="hFull">全画面</button></div>`;
    $('hNext').onclick=next; $('hFull').onclick=full;
  }
  function mount(r,key){ if(r.mount===key) return false; r.mount=key; return true; }

  function renderLobby(r){
    const mon=$('mon'), url=location.origin+location.pathname+'#'+r.code;
    if(mount(r,'lobby')){
      const set=Object.assign({field:'ino',genre:'',n:10,pace:PACE,paceKy:KY_PACE,limit:30,limitKy:KY_LIMIT,calc:'',style:'',dobon:3,win:WIN,review:''},load(SET_KEY,{}));
      const qr=qrcode(0,'M'); qr.addData(url); qr.make();
      const opt=(v,cur,label)=>`<option value="${esc(v)}" ${v===cur?'selected':''}>${esc(label)}</option>`;
      mon.innerHTML=`<div class="lobby">
          <div class="panelbox joinbox">
            <div>スマホで読み取って参加</div>${qr.createSvgTag({cellSize:4,margin:8,scalable:true})}
            <div class="url">${esc(url.replace(/^https?:\/\//,'').replace(/#.*/,''))}</div>
            <div>コード</div><div class="bigcode">${esc(r.code)}</div>
          </div>
          <div class="rightcol">
            <div class="panelbox mems"><div class="memhead"><b id="hCount"></b><span id="hTeamCtl"><button class="btn quiet" id="hSplit">強さが均等になるように分け直す</button><button class="btn quiet" id="hKick" aria-pressed="false">生徒を外す</button></span></div><div class="memlist" id="hMems"></div></div>
            <div class="panelbox">
              <div class="sets">
                <label class="w2">遊び方<select id="sStyle">${STYLES.map(([v,l])=>opt(v,set.style,l)).join('')}</select></label>
                <label>チーム戦<select id="sTeams">${Array.from({length:16},(_,k)=>k?k+1:0).map(n=>opt(n,r.meta.teams||0,n?n+'チーム':'なし')).join('')}</select></label>
                <label id="lWin">勝利得点<select id="sWin">${WIN_OPTS.map(n=>opt(n,set.win,n+'点先取')).join('')}</select></label>
                <label id="lDobon">ドボン<select id="sDobon">${DOBON_OPTS.map(n=>opt(n,set.dobon,n?'ミス'+n+'回':'なし')).join('')}</select></label>
                <label>分野<select id="sField">${QS.fieldList().map(f=>opt(f.key,set.field,f.label)).join('')}</select></label>
                <label>範囲<select id="sScope"></select></label>
                <label id="lCalc">計算問題<select id="sCalc">${[['','すべて'],['nocalc','計算なし'],['calc','計算あり']].map(([v,l])=>opt(v,set.calc,l)).join('')}</select></label>
                <label id="lN">問題数<select id="sN">${N_OPTS.map(n=>opt(n,set.n,n+'問')).join('')}</select></label>
                <label id="lReview">答え合わせ<select id="sReview">${REVIEWS.map(([v,l])=>opt(v,set.review,l)).join('')}</select></label>
                <label>次の問題へ<select id="sPace">${PACE_OPTS.map(n=>opt(n,set.pace,n?'自動（'+n+'秒後）':'先生が進める')).join('')}</select></label>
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
      // 共通テストセットは記述が長いので、制限時間と次へ進む秒数を別に覚えておく
      const field=()=>{ scopes(); const ky=KY.isKyotsu($('sField').value); $('sLimit').value=ky?set.limitKy:set.limit; $('sPace').value=ky?set.paceKy:set.pace; };
      $('sField').onchange=field; $('sCalc').onchange=scopes; field();
      r.kicking=false; r.picked=null;
      $('sTeams').onchange=()=>{
        let n=+$('sTeams').value;
        if(!n&&$('sStyle').value==='sum'){ n=SUM_TEAMS; $('sTeams').value=n; toast('この遊び方はチーム戦だけです'); }
        r.ref.child('meta').update({teams:n,team:n?splitTeams(r,n):null}).catch(()=>toast('変えられませんでした'));
      };
      $('hSplit').onclick=()=>r.ref.child('meta/team').set(splitTeams(r,r.meta.teams)).catch(()=>toast('分けられませんでした'));
      $('hKick').onclick=()=>{ r.kicking=!r.kicking; r.picked=null; $('hKick').setAttribute('aria-pressed',r.kicking); renderHost(); };
      const styles=()=>{ const v=$('sStyle').value, b=v==='buzz', t=v==='sum'; $('lWin').hidden=!b; $('lDobon').hidden=!b&&!t; $('lReview').hidden=b||t; $('lN').hidden=b; if(t&&!r.meta.teams){ $('sTeams').value=SUM_TEAMS; $('sTeams').onchange(); } };
      $('sStyle').onchange=()=>{
        if($('sStyle').value==='sum'){
          for(const k in SUM_SET) $(k).value=SUM_SET[k];
          if($('sLimit').value==='0') $('sLimit').value=KY.isKyotsu($('sField').value)?KY_LIMIT:30;  // 時間で締め切る遊び方なので、なしにはしない
        }
        styles();
      };
      styles();
      $('hNext').onclick=next; $('hFull').onclick=full;
      $('hBye').onclick=()=>{ if(confirm('ルームを閉じます。生徒の画面も終了します。よろしいですか？')) r.ref.child('meta').update({phase:'bye',created:0}).catch(()=>toast('閉じられませんでした')); };
      $('hMems').onclick=e=>{
        const b=e.target.closest('[data-pid]'), col=e.target.closest('[data-team]');
        if(r.picked&&col&&(!b||b.dataset.pid!==r.picked)){  // 選んだ名前を、押したチームへ移す
          const p=r.picked; r.picked=null; renderHost();
          r.ref.child('meta/team/'+p).set(+col.dataset.team).catch(()=>toast('変えられませんでした')); return;
        }
        if(!b) return;
        const p=b.dataset.pid, n=r.meta.teams;
        if(n>2&&!r.kicking){ r.picked=r.picked===p?null:p; renderHost(); return; }
        if(n&&!r.kicking){ r.ref.child('meta/team/'+p).set(((teamOf(r.meta,p)||0)+1)%n).catch(()=>toast('変えられませんでした')); return; }
        if(confirm('「'+b.textContent+'」さんをルームから外しますか？\n（本人がもう一度「参加する」を押すと戻れます）')){
          r.kicking=false; $('hKick').setAttribute('aria-pressed',false);  // 1人外したら、ふつうの操作に戻す
          r.ref.child('meta/kick/'+p).set(TS()).catch(()=>toast('外せませんでした')); renderHost();
        }
      };
    }
    const S=students(r);
    $('hCount').textContent=`参加者 ${S.length}人`;
    $('hNext').disabled=!S.length;
    const n=r.meta.teams||0, kick=!n||r.kicking;
    $('hTeamCtl').hidden=!n; $('sTeams').value=n;
    $('hKick').textContent=r.kicking?'外すのをやめる':'生徒を外す';
    const chip=p=>`<button class="chip${colorOf(r.members,p)}${r.conn[p]===true?'':' off'}${r.picked===p?' picked':''}" data-pid="${esc(p)}" title="${kick?'押すとルームから外せます':'押すとチームを移せます'}">${esc(r.members[p].name)}</button>`;
    $('hMems').classList.toggle('teams',!!n); $('hMems').classList.toggle('many',n>4);
    setHTML($('hMems'),!S.length?'<span class="muted">生徒の参加を待っています</span>'
      :n?[...Array(n)].map((_,k)=>{ const T=S.filter(p=>teamOf(r.meta,p)===k); return `<div class="tcol t${k}" data-team="${k}"><b>${teamName(k)}　${T.length}人</b><div>${T.map(chip).join('')}</div></div>`; }).join('')+`<div class="muted tnote">${r.kicking?'外す生徒の名前を押してください':r.picked?'移す先のチームを押してください':(n>2?'名前を押してから、移す先のチームを押すと移せます。':'名前を押すと、もう一方のチームに移ります。')+'分け直すときは、これまでの順位を使います'}</div>`
      :S.map(chip).join(''));
  }
  function full(){
    if(document.fullscreenElement) document.exitFullscreen();
    else if(document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(()=>{});
  }

  // 共通テストセットは画面の割り付けが違うので、作り直す単位を分ける
  const gameKey=(m,q)=>'game:'+(m.view==='choices'?'choices':'grid')+(q.long?':long':'')+(m.style?':'+m.style:'')+(m.teams?':team':'');
  function renderGame(r){
    const m=r.meta, q=Q(m.qs[m.idx]), view=m.view==='choices'?'choices':'grid';
    if(!q){ toast('問題データを読み込めませんでした。ページを読み込み直してください'); return; }
    if(mount(r,gameKey(m,q))){
      const qa=`<div class="qbox" id="hQ"></div><div class="qbox side"><div class="ans" id="hSide"></div></div>`;
      $('mon').innerHTML=`
        <div class="top"><span class="no" id="hNo"></span><span class="tag" id="hTag"></span><span class="code">コード <b>${esc(r.code)}</b></span></div>
        <div class="time" id="hTime"><i></i></div>
        ${m.teams?'<div class="teambar" id="hTeam"></div>':''}
        ${isBuzz(m)?'<div class="buzzbar" id="hBuzz"></div>':''}
        <div class="stage ${view}${q.long?' long':''}">${view==='grid'
          ? `<div class="strip">${qa}</div><div class="cells" id="hCells"></div>`
          : `<div class="left">${qa}</div><div class="rows" id="hRows"></div>`}</div>
        <div class="ctrl"><button class="btn main" id="hNext"></button><button class="btn" id="hHold" hidden></button>
          <div class="seg"><button data-v="grid" class="${view==='grid'?'on':''}">一斉に○×</button><button data-v="choices" class="${view==='choices'?'on':''}">選択肢と名前</button></div>
          <span class="sp"></span>${themeBtn()}<button class="btn quiet fs" id="hFull">全画面</button><button class="btn quiet" id="hStop">途中で終わる</button></div>`;
      $('hNext').onclick=next; $('hFull').onclick=full;
      $('mon').querySelectorAll('.seg button').forEach(b=>b.onclick=()=>r.ref.child('meta/view').set(b.dataset.v));
      $('hHold').onclick=()=>step(x=>x.hold?{hold:null,revAt:serverNow()}:{hold:true});
      $('hStop').onclick=()=>{ if(confirm('途中で終わって、待機画面に戻りますか？')) r.ref.child('meta').update({phase:'lobby'}); };
      r.cells={};
    }
    // チーム戦では、同じチームの人を並べる
    const S=m.teams?students(r).sort((a,b)=>teamOf(m,a)-teamOf(m,b)):students(r), i=m.idx, A=S.filter(p=>!wasDead(m,p)), done=A.filter(p=>ansOf(r,p,i)).length;  // A はこの問題に答えられる人
    $('hNo').textContent=(m.rv?'答え合わせ　':'')+`第${i+1}問`+(isBuzz(m)?`　${winOf(m)}点先取`:` / ${m.qs.length}`);
    $('hTag').textContent=q.genre;
    $('hNext').textContent=m.phase==='ask'?(secret(m)?(hasNext(r)?'次の問題へ':'回答を終える'):'締め切る'):m.phase==='closed'?'正解発表':nextText(r,m);
    $('hHold').hidden=!(m.pace&&m.phase==='reveal');
    $('hHold').textContent=m.hold?'▶ 自動で進む':'⏸ 止めて解説';
    if(m.teams){ many($('hTeam'),teamScores(r).list.length); setHTML($('hTeam'),teamBar(r)); }  // 問題文を枠に合わせる前に、帯の高さを決めておく
    drawTime($('hTime'),m);
    const stmts=q.long&&!q.combo&&view==='grid'?q.choices.map((c,k)=>`<div class="st${m.phase==='reveal'&&c.ok?' ok':''}"><b>${NUM[k]}</b><span>${c.html}</span></div>`).join(''):'';
    if(setHTML($('hQ'),imgOf(q.pic)+`<div class="qtext">${q.q}${stmts}${q.multi?'<div class="muted">あてはまるものをすべて選ぶ</div>':''}</div>`)) fit($('hQ').querySelector('.qtext'),$('hQ'),2.3);
    if(isBuzz(m)) renderBuzz(r);
    const right=A.filter(p=>isRight(q,ansOf(r,p,i))).length;
    const side=$('hSide');
    if(m.phase==='reveal'){
      if(setHTML(side,`<div class="right">正解 ${q.long&&!q.combo?rightNo(q):rightHTML(q)}</div>${isBuzz(m)?'':`<div><b>${A.length}人中 ${right}人が正解</b></div>`}${isSum(m)?dobonHTML(r,A):''}${m.style==='speed'?fastHTML(r):''}<div>${q.exps&&view==='choices'?'':q.explanation}</div>`)) fit(side,side.parentElement,1.35);
    }else if(isBuzz(m)){
      const top=ranking(r).filter(x=>x.score>0).slice(0,3);
      if(setHTML(side,`<b>いまの順位</b>${top.map(x=>`<div>${['🥇','🥈','🥉'][x.rank-1]||x.rank+'位'} ${nameChip(r,x.pid)} <b>${x.score}点</b></div>`).join('')||'<div class="muted">まだ得点した人はいません</div>'}`)) fit(side,side.parentElement,1.35);
    }else{
      side.style.fontSize='';
      setHTML(side,`<div class="count"><b>${done}</b><small> / ${A.length}人 ${m.phase==='closed'?'回答（締切）':'回答ずみ'}</small></div>${m.phase==='ask'&&A.length&&done===A.length?'<div class="right">全員回答！</div>':''}`);
    }
    if(view==='grid') renderCells(r,q,S); else renderRows(r,q,S);
  }
  const nameChip=(r,p)=>`<span class="chip${colorOf(r.members,p)}">${mark(r.meta,p)}${esc((r.members[p]||{}).name)}</span>`;
  const dobonHTML=(r,A)=>A.filter(p=>lostOf(r.meta,p)!=null).map(p=>`<div>💥 ${nameChip(r,p)} <b>ドボン！${lostOf(r.meta,p)?` ${lostOf(r.meta,p)}点没収`:''}</b></div>`).join('');
  const fastHTML=r=>{
    const o=speedOrder(r).filter(x=>(r.meta.got||{})[x.pid]).slice(0,3);
    return o.length?`<div class="fast">${o.map(x=>`<span>⚡${nameChip(r,x.pid)} ${(x.t/1000).toFixed(1)}秒 <b>+${r.meta.got[x.pid]}</b></span>`).join('')}</div>`:'';
  };
  // 早押しの帯：正解者と、押した速さの順の名前（判定がすんだ人には ○× を付ける）
  function renderBuzz(r){
    const m=r.meta, L=m.last, W=winner(m), O=pressOrder(r), N=O.length>6?5:6;
    const list=O.slice(0,N).map((p,k)=>`<span class="pr"><small>${k+1}</small>${nameChip(r,p)}<small>${((ansOf(r,p,m.idx).t||0)/1000).toFixed(1)}秒</small>${(m.got||{})[p]?'<b>○</b>':(m.out||{})[p]?`<b>${isDead(m,p)?'💥':'×'}</b>`:''}</span>`).join('')+(O.length>N?`<span>ほか${O.length-N}人</span>`:'');
    const text=L?`<b>○ 正解！</b> ${nameChip(r,L.pid)} ${W?`<b>🎉 ${W.team==null?'':teamName(W.team)+'、'}${winOf(m)}点先取で勝利！</b>`:'<span>+1点</span>'}`
      :m.phase!=='ask'?'<span>正解者なし</span>':O.length?'':'<span>わかった人は、選択肢を押そう！</span>';
    const el=$('hBuzz'); el.className='buzzbar'+(L?' ok':''); setHTML(el,(text?`<span class="bt">${text}</span>`:'')+(list?`<span class="qu">${list}</span>`:''));
    if(L) bigMark(r);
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
  const teamCls=(m,p)=>{ const k=teamOf(m,p); return k==null?'':' tm t'+k; };
  function renderCells(r,q,S){
    const box=$('hCells'), m=r.meta, i=m.idx;
    for(const p in r.cells) if(!S.includes(p)){ r.cells[p].remove(); delete r.cells[p]; }
    S.forEach(p=>{
      let el=r.cells[p];
      if(!el){ el=r.cells[p]=document.createElement('div'); box.appendChild(el); }
      const a=ansOf(r,p,i), rev=m.phase==='reveal', ok=rev&&isRight(q,a);
      const sc=scoreOf(r,p,rev?i:i-1);
      const cls=rev?(ok?'ok':a?'ng':'miss'):a?'done':m.phase==='closed'?'miss':'';
      if(isBuzz(m)) return buzzCell(r,q,p,el);
      if(isSum(m)) return sumCell(r,p,el,cls,a,ok);
      const cn='cell '+cls+teamCls(m,p)+(r.conn[p]===true?'':' off');
      if(el.className!==cn) el.className=cn;
      const mk=rev&&a?`<div class="mk">${ok?'○':'×'}</div>`:`<div class="mk word">${a?'回答ずみ':rev||m.phase==='closed'?'未回答':'考え中'}</div>`;
      const pick=rev&&a&&!q.ox?picksOf(a).map(k=>NUM[k]).join('')+'　':'';
      setHTML(el,`<div class="nm">${esc(r.members[p].name)}</div>${mk}<div class="pt">${pick}${m.style==='speed'&&!secret(m)?`<span>${rev&&(m.got||{})[p]?'+'+m.got[p]+'　':''}${totOf(m,p)}点</span>`:secret(m)?'':`<span>${sc.score}問正解</span>`}${!secret(m)&&sc.streak>=3?` <span>🔥${sc.streak}</span>`:''}</div>`);
    });
    if(m.teams) S.forEach((p,k)=>{ r.cells[p].style.order=k; });
    layoutCells(S.length);
  }

  function sumCell(r,p,el,cls,a,ok){
    const m=r.meta, out=wasDead(m,p), lost=lostOf(m,p), rev=m.phase==='reveal', late=rev&&!a&&(m.out||{})[p];
    const cn='cell '+(out?'miss':late?'ng':cls)+teamCls(m,p)+(r.conn[p]===true?'':' off');
    if(el.className!==cn) el.className=cn;
    const mk=out?'ドボン':rev&&a?(ok?'○':'×'):a?'回答ずみ':late?'時間切れ':rev||m.phase==='closed'?'未回答':'考え中';
    setHTML(el,`<div class="nm">${esc(r.members[p].name)}</div><div class="mk${mk.length>1?' word':''}">${mk}</div><div class="pt">${lost!=null?`<span>💥ドボン</span>${lost?` <span>${lost}点没収</span>`:''}`:`<span>${totOf(m,p)}点</span> <span>${missText(m,p)}</span>`}</div>`);
  }
  function buzzCell(r,q,p,el){
    const m=r.meta, a=ansOf(r,p,m.idx), rank=pressOrder(r).indexOf(p);
    const [cls,mk]=(m.got||{})[p]?['ok','○']:(m.out||{})[p]?['ng','×']:isDead(m,p)?['miss','ドボン']:rank>=0?['done',rank+1+'番目']:['',''];
    const cn='cell '+cls+teamCls(m,p)+(r.conn[p]===true?'':' off');
    if(el.className!==cn) el.className=cn;
    const pick=a&&!q.ox&&(cls!=='done'||m.phase==='reveal')?picksOf(a).map(k=>NUM[k]).join('')+'　':'';
    setHTML(el,`<div class="nm">${esc(r.members[p].name)}</div><div class="mk${mk.length>1?' word':''}">${mk}</div><div class="pt">${pick}<span>${totOf(m,p)}点</span> <span>${isDead(m,p)&&cls==='ng'?'💥ドボン':missText(m,p)}</span></div>`);
  }

  /* ---------- 画面2：選択肢と、選んだ人の名前 ---------- */
  function renderRows(r,q,S){
    const m=r.meta, i=m.idx, buzz=isBuzz(m), show=buzz||m.phase!=='ask', rev=m.phase==='reveal';
    const chip=p=>nameChip(r,p)+(rev&&(m.got||{})[p]?`<b class="gp">+${m.got[p]}</b>`:'');
    // 早押しは速い順。回答中は、判定がすんだ人だけ出す。スピードの正解発表は早い順
    const T=p=>(ansOf(r,p,i)||{}).t||0;
    S=S.filter(p=>!isSum(m)||!wasDead(m,p));
    if(buzz) S=pressOrder(r).filter(p=>rev||(m.out||{})[p]);
    else if(rev&&m.style==='speed') S=S.slice().sort((a,b)=>T(a)-T(b));
    let html=q.choices.map((c,k)=>{
      const who=show?S.filter(p=>{ const x=picksOf(ansOf(r,p,i)); return x&&x.includes(k); }):[];
      const cols=buzz?who.length>0:show;  // 早押しは、選んだ人がいる行だけ名前の欄を出す
      return `<div class="row${cols?'':' wide'}${rev?(c.ok?' ok':' dim'):''}"><b>${q.ox?(k?'×':'○'):k+1}</b><div class="txt">${q.ox?(k?'まちがい':'正しい'):imgOf(c.html)}${rev&&q.exps?`<div class="exp">${q.exps[k]}</div>`:''}</div>`
        +(cols?`<div class="who">${who.map(chip).join('')}</div>${buzz?'':`<div class="n">${who.length}<small>人</small></div>`}`:'')+'</div>';
    }).join('');
    const yet=S.filter(p=>!ansOf(r,p,i));
    if(yet.length&&!buzz) html+=`<div class="row none"><div class="txt">${show?'未回答':'考え中'}</div><div class="who">${yet.map(chip).join('')}</div></div>`;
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
    const m=r.meta, W=winner(m);
    if(mount(r,'end:'+m.round)){
      $('mon').innerHTML=`<div class="top"><span class="no">結果発表${W?`　🎉 ${esc(W.team==null?(r.members[W.pid]||{}).name+'さん':teamName(W.team))}の勝利！`:''}</span><span class="tag">${esc(QS.scopeLabel(m.genre))}</span><span class="code">コード <b>${esc(r.code)}</b></span></div>
        <div class="final"><div class="panelbox">${m.teams?'<h2>🏆 チームの結果</h2><div class="tfinal" id="hTeam"></div>':'<h2>🏆 ランキング</h2>'}<div class="scroll" id="hRank"></div></div>
        <div class="panelbox"><div class="lhead"><h2>📖 問題の振り返り</h2><button class="btn quiet" id="hSort"></button></div><div class="scroll" id="hList"></div></div></div>
        <div class="ctrl"><button class="btn main" id="hNext">もう一度（待機画面へ）</button><button class="btn" id="hWide"></button><span class="sp"></span>${themeBtn()}<button class="btn quiet fs" id="hFull">全画面</button></div>`;
      $('hNext').onclick=next; $('hFull').onclick=full;
      r.wide=false; r.byMiss=false;
      $('hWide').onclick=()=>{ r.wide=!r.wide; renderFinal(r); };
      $('hSort').onclick=()=>{ r.byMiss=!r.byMiss; renderFinal(r); $('hList').scrollTop=0; };
      $('hList').onclick=e=>{ const b=e.target.closest('.qrow'); if(b) b.setAttribute('aria-expanded',b.parentElement.classList.toggle('open')); };
    }
    $('mon').querySelector('.final').classList.toggle('wide',r.wide);
    $('hWide').textContent=r.wide?'🏆 順位も表示':'📖 振り返りを大きく表示';
    $('hSort').textContent=r.byMiss?'出題順に並べる':'まちがいの多い順に並べる';
    if(m.teams) many($('hTeam'),teamScores(r).order.length);
    if(m.teams) setHTML($('hTeam'),teamScores(r).order.map(t=>`<div class="team t${t.k}${t.rank===1?' win':''}"><b>${t.rank===1?'👑 ':t.rank+'位 '}${TEAMS[t.k]}チーム</b><span>${t.text}</span></div>`).join(''));
    // 前の画面に出すのは上位10人まで。全員の順位は各自の画面に出る
    setHTML($('hRank'),ranking(r).slice(0,10).map(x=>`<div class="rank${x.rank<=3&&x.score?' t':''}"><span class="p">${x.score&&['🥇','🥈','🥉'][x.rank-1]||x.rank+'位'}</span><span class="nm">${mark(m,x.pid)}${esc(x.name)}</span><span>${hasPts(m)?x.score+'点':`${x.score} / ${m.qs.length}`}${hasMiss(m)?` <small>${x.dead?'💥ドボン':missText(m,x.pid)}</small>`:''}</span></div>`).join('')+(students(r).length>10?'<div class="muted">11位からは自分の画面で確認できます</div>':''));
    setHTML($('hList'),reviewHTML(r));
  }
  // 出題した問題の一覧。押すと、選択肢と選んだ人、解説が開く
  function reviewHTML(r){
    const m=r.meta, S=students(r);
    const L=m.qs.slice(0,(m.idx|0)+1).map((id,i)=>{ const q=Q(id); return {q,i,n:S.filter(p=>q&&isRight(q,ansOf(r,p,i))).length}; }).filter(x=>x.q);
    if(r.byMiss) L.sort((a,b)=>a.n-b.n||a.i-b.i);
    return L.map(({q,i,n})=>{
      const rows=q.choices.map((c,k)=>{
        const who=S.filter(p=>(picksOf(ansOf(r,p,i))||[]).includes(k));
        return `<div class="qc${c.ok?' ok':''}"><b>${q.ox?(k?'×':'○'):k+1}</b><div class="txt">${q.ox?(k?'まちがい':'正しい'):imgOf(c.html)}${q.exps?`<div class="exp">${q.exps[k]}</div>`:''}</div><div class="who">${who.map(p=>nameChip(r,p)).join('')}</div></div>`;
      }).join('');
      return `<div class="qitem"><button class="qrow" aria-expanded="false"><span class="qn">第${i+1}問</span><span class="qt">${imgOf(q.pic)}<span>${q.q}</span><span class="right">正解 ${q.long&&!q.combo?rightNo(q):rightHTML(q)}</span></span><span class="qr${n?'':' zero'}">${isBuzz(m)?(n?'正解あり':'正解者なし'):`${n}<small>/${S.length}人正解</small>`}</span></button>
        <div class="qmore">${rows}${q.exps?'':`<div>${q.explanation}</div>`}</div></div>`;
    }).join('');
  }

  document.addEventListener('keydown',e=>{
    if(!room||room.render!==renderHost||e.repeat||/^(SELECT|INPUT|BUTTON)$/.test(e.target.tagName)&&e.key!=='ArrowRight'&&e.key!=='PageDown') return;
    if(e.target.tagName==='SELECT') return;
    if(room.meta&&room.meta.phase==='end') return;  // 振り返りの途中で、キーで待機画面に戻ってしまわないように
    if([' ','ArrowRight','PageDown','Enter'].includes(e.key)){ const b=$('hNext'); e.preventDefault(); if(b&&!b.disabled) next(); }
  });
  window.addEventListener('resize',()=>{
    if(!room||room.render!==renderHost||!/^game/.test(room.mount||'')) return;
    room.mount=null; renderHost();
  });

  /* ================= 生徒 ================= */
  async function join(code,name){
    const m=me(), meta=await readMeta(code);
    const mem=(await getDb().ref(ROOT+'/'+code+'/members').once('value')).val()||{};
    if(!mem[m.pid]&&Object.keys(mem).length>=MAX_STUDENTS) throw new Error('満員です（最大'+MAX_STUDENTS+'人）');
    const res=await QS.loadAll(), bad=res.find(x=>x.status==='rejected');
    if(bad) throw bad.reason;
    closeRoom();
    const r=room=newRoom(code);
    Object.assign(r,{me:m,name,ans:{},ansRound:null,sel:[],selKey:'',render:renderStudent,wasKicked:(meta.kick||{})[m.pid]||null});
    history.replaceState(null,'',location.pathname+location.search+'#'+code);
    await r.ref.child('members/'+m.pid).set({name,joined:(mem[m.pid]&&mem[m.pid].joined)||serverNow(),back:TS()});
    if(room!==r) return;
    app.innerHTML='<div class="page" id="stu"></div>';
    const connRef=r.ref.child('conn/'+m.pid);
    listen(r,getDb().ref('.info/connected'),s=>{ if(s.val()!==true) return; connRef.onDisconnect().set(TS()); connRef.set(true); });
    listen(r,r.ref.child('meta'),s=>{
      const meta=s.val();
      if(!meta||meta.phase==='bye'){ home('','授業は終わりました。おつかれさま！'); return; }
      // 時刻合わせ（途中参加・読み込み直しの1回目は、いつ送られた合図か分からないので使わない）
      const stage=[meta.round,meta.idx,meta.phase].join(), live=r.stage&&r.stage!==stage;
      r.stage=stage;
      if(live&&meta.phase==='ready'){ r.sync=null; syncTo(r,meta.sentAt); }
      if(live&&meta.phase==='ask') syncTo(r,meta.startAt);
      const kicked=(meta.kick||{})[m.pid];
      if(kicked&&kicked===r.wasKicked){  // 入り直したところ。先生の画面が印を消すのを待つ
        setHTML($('stu'),'<div class="wait"><div class="big">ルームに戻っています…</div></div>'); return;
      }
      if(kicked){ connRef.onDisconnect().cancel(); connRef.set(TS()); home(code,'ルームから外れました。「参加する」を押すと戻れます'); return; }
      r.meta=meta;
      if(meta.round&&r.ansRound!==meta.round){
        if(r.ansOff) r.ansOff();
        r.ansRound=meta.round; r.ans={}; r.logged=false;
        // 前の画面と同じ色を自分の名前にも付ける
        r.ref.child('members').once('value').then(x=>{ r.color=colorOf(x.val()||{},m.pid); if(room===r) renderStudent(); }).catch(()=>{});
        r.ansOff=watchRound(r,'/'+m.pid,renderStudent);
      }
      if(meta.phase!=='lobby') preload(r,(meta.idx|0)+1);
      renderStudent();
    });
    r.offs.push(()=>{ if(r.ansOff) r.ansOff(); });
    r.tick=setInterval(()=>{
      const mt=r.meta; if(room!==r||!mt||mt.phase!=='ask') return;
      drawTime($('sTime'),mt);
      const open=openKey(r);
      if(r.open!==open){ r.open=open; renderStudent(); }
    },100);
  }
  const inTime=m=>m.phase==='ask'&&(!m.limit||serverNow()-m.startAt<m.limit*1000);
  // 早押しは1問に1回だけ。スピードも選び直しなし
  const canAnswer=(m,r=room)=>inTime(m)&&!((isBuzz(m)||m.style==='speed')&&r.ans[m.idx])&&canTry(m,r.me.pid);
  const openKey=r=>[inTime(r.meta),canAnswer(r.meta,r)].join();  // 時間がたつと変わる、画面の状態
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
    r.open=openKey(r);  // 今の表示の状態。時間切れなどで変わると tick が描き直す
    const i=m.idx|0, inGame=['ask','closed','reveal'].includes(m.phase);
    const upto=m.phase==='reveal'?i+1:i;
    const got=inGame?m.qs.slice(0,upto).filter((id,k)=>isRight(Q(id),r.ans[k])).length:0;
    const my=r.me.pid, score=secret(m)?'':hasPts(m)?`<span>${totOf(m,my)}点${hasMiss(m)?'・'+missText(m,my):''}</span>`:`<span>${got}問正解</span>`;
    const head=`<div class="shead"><span class="nm"><span class="chip${r.color||''}">${mark(m,my)}${esc(r.name)}</span></span>${online?'':'<span class="net">再接続中…</span>'}${inGame?`<span>${i+1}${isBuzz(m)?'':'/'+m.qs.length}問目</span>${score}`:`<span>コード ${esc(r.code)}</span>`}${themeBtn('mini')}</div>`;
    if(m.phase==='lobby'){ setHTML(box,head+`<div class="wait"><div class="big">参加できました！</div>${teamOf(m,my)==null?'':`<div class="tcard t${teamOf(m,my)}">あなたは ${teamName(teamOf(m,my))}</div>`}<div>前の画面を見て、始まるのを待ってね</div></div>`); return; }
    if(m.phase==='check'){ setHTML(box,head+'<div class="wait"><div class="big">全問おわり！</div><div>前の画面で答え合わせをします</div></div>'); return; }
    if(m.phase==='end'){ renderStudentEnd(r,box,head); return; }
    if(m.phase==='ready'){ setHTML(box,head+`<div class="wait"><div>まもなくスタート</div>${m.style?`<div>${ruleText(m)}</div>`:''}<div class="big">前の画面に注目！</div></div>`); return; }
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
    if(isBuzz(m)&&!rev) foot=buzzFoot(r,m,a,open,q);
    else if(rev){
      const ok=isRight(q,a);
      foot=`<div class="result ${ok?'ok':(isBuzz(m)||wasDead(m,my))&&!a?'':'ng'}"><b class="mark">${ok?'○ 正解！':a?'× 残念':isBuzz(m)||wasDead(m,my)?'この問題の答え':isSum(m)&&(m.out||{})[my]?'× 時間切れ':'未回答'}${(m.got||{})[my]?` +${m.got[my]}点`:''}</b>${ok&&isBuzz(m)&&m.last&&m.last.pid!==my?`<div>${esc(m.last.name)}さんのほうが早く正解しました</div>`:''}${isSum(m)&&lostOf(m,my)!=null?`<div><b>💥 ドボン！${lostOf(m,my)?` ${lostOf(m,my)}点が没収されました`:''}</b></div>`:''}${ok?'':`<div><b>正解 ${q.long&&!q.combo?rightNo(q):rightHTML(q)}</b></div>`}<div>${q.exps?'解説は、それぞれの記述の下にあります':q.explanation}</div></div>`;
    }else if(isDead(m,my)) foot='<div class="status">💥 ドボン！ ここからはチームを応援してね</div>';
    else if(!open&&sent&&inTime(m)) foot='<div class="status">送りました！ みんなの回答を待っています</div>';
    else if(!open) foot='<div class="status">締切！ 前の画面に注目</div>';
    else{
      // 選び直せることが分かるように、選択肢が長くても見える画面の下に出す（スピードは、答えたらここには来ない）
      const until=m.limit?'制限時間':'締切', again=m.style!=='speed';
      const text=!sent?(q.multi?'あてはまるものをすべて選んで「決定」':'答えを1つ選んでね')+(again?`（${until}まで選び直せます）`:'')
        :q.multi&&!same?'まだ変わっていません。「この答えに変える」を押してね':`送りました！ ${until}まで、${q.multi?'選び直せます':'別の選択肢を押すと変えられます'}`;
      foot=`<div class="bfoot">${q.multi?`<button class="btn main" id="sDecide" ${!r.sel.length||same?'disabled':''}>${sent?'この答えに変える':'決定'}</button>`:''}<div class="${sent?'status':'muted'}">${text}</div></div>`;
    }
    const changed=setHTML(box,head+`<div class="time" id="sTime"><i></i></div><div class="sq">${imgOf(q.pic)}<div>${q.q}</div></div>
      <div class="schoices${q.ci?' imgs':''}${q.ox?' ox':''}${q.combo?' combo':''}">${choices}</div>${foot}`);
    drawTime($('sTime'),m);
    if(rev&&isBuzz(m)&&(m.got||{})[my]) bigMark(r);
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
  // 早押しのとき、画面の下に固定する部分
  function buzzFoot(r,m,a,open,q){
    let s;
    if((m.out||{})[r.me.pid]) s=`<div class="status">× ちがいました。${isDead(m,r.me.pid)?'💥 ドボン！ ここからは前の画面で応援してね':'次の問題でがんばろう'}</div>`;
    else if(isDead(m,r.me.pid)) s='<div class="status">💥 ドボン！ ここからは前の画面で応援してね</div>';
    else if(a) s='<div class="status">送りました！ 判定中…</div>';
    else if(!open) s='<div class="status">締切！ 前の画面に注目</div>';
    else s=`<div class="status big">早い者勝ち！ 答えを${q.multi?'すべて選んで「決定」':'押してね（1回だけ）'}</div>${q.multi?`<button class="btn main" id="sDecide" ${r.sel.length?'':'disabled'}>決定</button>`:''}`;
    return `<div class="bfoot">${s}</div>`;
  }
  function renderStudentEnd(r,box,head){
    const m=r.meta, f=(m.final||{})[r.me.pid];
    // 出題した問題をすべて並べる。mk は自分の結果（早押しで答えていない問題は印なし）
    const list=m.qs.slice(0,(m.idx|0)+1).map((id,i)=>{ const q=Q(id), a=r.ans[i]; return {q,i,a,ok:q&&isRight(q,a),mk:!a?(isBuzz(m)||isDead(m,r.me.pid)?'':'未回答'):isRight(q,a)?'○':'×'}; }).filter(x=>x.q);
    const score=m.qs.filter((id,i)=>isRight(Q(id),r.ans[i])).length;
    const k=teamOf(m,r.me.pid), ft=k==null?null:(m.finalT||{})['t'+k];
    if(setHTML(box,head+`${ft?`<div class="tcard t${k}">${ft[0]===1?'👑 優勝！ ':ft[0]+'位　'}${teamName(k)}　${ft[1]}</div>`:''}<div class="card" style="text-align:center"><div class="sq">${hasPts(m)?`${totOf(m,r.me.pid)}点（${score}問正解）`:`${m.qs.length}問中 ${score}問正解`}</div>${f?`<div class="wait"><div class="big">${f[0]}位</div>${f[2]?'<div>💥 ドボン</div>':''}</div>`:''}</div>
      <div class="card"><h2>📖 問題の振り返り</h2>${list.map(x=>`<div class="rev"><b>第${x.i+1}問 <span class="${x.ok?'good':'bad'}">${x.mk}</span></b>${imgOf(x.q.pic)}<div>${x.q.q}</div>${x.a&&!x.ok&&!x.q.ox?`<div class="bad">あなたの答え ${x.q.choices.map((c,k)=>picksOf(x.a).includes(k)?NUM[k]+' '+imgOf(c.html):'').filter(Boolean).join('　')}</div>`:''}<div><b>正解 ${rightHTML(x.q)}</b></div><div class="muted">${x.q.explanation}</div></div>`).join('')}</div>`)) scrollTo(0,0);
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
