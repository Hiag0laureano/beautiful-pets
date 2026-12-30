(function(){
  function name(){
    try{var h=JSON.parse(localStorage.getItem('bp_header_user')||'null');if(h&&h.firstName)return h.firstName;}catch(e){}
    var g=document.getElementById('accountGreeting');
    if(g){var m=g.textContent.match(/Olá, ([^!]+)!/);if(m)return m[1];}
    return '';
  }
  function logged(){
    if(location.pathname.endsWith('/conta.html'))return true;
    try{if(localStorage.getItem('bp_header_user'))return true;
      for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i)||'';if(k.indexOf('sb-')===0)return true;}
    }catch(e){}
    return document.cookie.indexOf('sb-')>-1;
  }
  function paint(){
    if(!logged())return;
    var n=name();
    document.querySelectorAll('header a, #mobileMenu a').forEach(function(l){
      if(l.textContent.trim()==='Entrar'||l.textContent.trim()==='Meu perfil'){
        var t=n?'Olá, '+n:'Meu perfil';if(l.textContent.trim()!==t)l.textContent=t;
        l.href=location.pathname.includes('/pages/')?'conta.html':'pages/conta.html';
        l.style.background='#FFD166';l.style.color='#0A3454';l.style.fontWeight='800';
      }
    });
  }
  paint();setInterval(paint,400);
  new MutationObserver(paint).observe(document.body,{childList:true,subtree:true,characterData:true});
})();
