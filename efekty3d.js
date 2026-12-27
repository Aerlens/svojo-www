(function(){
  var reduced=window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* Naglowek zmniejsza sie przy przewijaniu, na kazdej stronie */
  var header=document.querySelector("header");
  if(header){
    var mini=false,ticking=false;
    function onScroll(){
      var y=window.scrollY||window.pageYOffset||0;
      if(!mini&&y>90){mini=true;header.classList.add("hdr-mini");}
      else if(mini&&y<36){mini=false;header.classList.remove("hdr-mini");}
      ticking=false;
    }
    window.addEventListener("scroll",function(){
      if(!ticking){ticking=true;window.requestAnimationFrame(onScroll);}
    },{passive:true});
    onScroll();
  }
  if(reduced)return;
  document.documentElement.classList.add("fx");

  /* Filmowe wejscia sekcji z gwarantowanym stanem widocznym */
  var targets=document.querySelectorAll(
    ".p-hero,.p-card,.p-guide,.p-beta,.p-grid,.p-toc,.p-proof,main.card,"+
    ".guide-card,.social-card,.sec-head,.proof-item,footer .p-social a,footer .p-mail");
  targets.forEach(function(el){el.classList.add("fx-reveal");});
  function show(el){el.classList.add("fx-in");}
  if("IntersectionObserver" in window){
    var io=new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if(en.isIntersecting){show(en.target);io.unobserve(en.target);}
      });
    },{threshold:0,rootMargin:"0px 0px 12% 0px"});
    targets.forEach(function(el){io.observe(el);});
  }else{
    targets.forEach(show);
  }
  /* Bezpieczniki: szybkie przewijanie, kotwice i resize nigdy nie zostawiaja czarnych sekcji */
  function sweep(){
    targets.forEach(function(el){
      var r=el.getBoundingClientRect();
      if(r.top<window.innerHeight*1.15)show(el);
    });
  }
  window.addEventListener("scroll",sweep,{passive:true});
  window.addEventListener("resize",sweep);
  window.addEventListener("hashchange",function(){setTimeout(sweep,60);});
  setTimeout(sweep,350);
  setTimeout(function(){targets.forEach(show);},2600);

  /* Przechylenie kart 3D pod kursorem i palcem */
  var cards=document.querySelectorAll(
    ".p-guide,.p-card,.p-beta,.p-social a,.p-mail,main.card,.guide-card,.social-card");
  cards.forEach(function(card){
    var raf=null;
    function tilt(e){
      var r=card.getBoundingClientRect();
      var cx=(e.touches?e.touches[0].clientX:e.clientX);
      var cy=(e.touches?e.touches[0].clientY:e.clientY);
      var x=(cx-r.left)/r.width-.5, y=(cy-r.top)/r.height-.5;
      if(raf)cancelAnimationFrame(raf);
      raf=requestAnimationFrame(function(){
        card.style.transform="perspective(950px) rotateY("+(x*6).toFixed(2)+"deg) rotateX("+(-y*6).toFixed(2)+"deg) translateY(-3px)";
      });
    }
    function reset(){if(raf)cancelAnimationFrame(raf);card.style.transform="";}
    card.addEventListener("pointermove",tilt,{passive:true});
    card.addEventListener("pointerleave",reset);
    card.addEventListener("pointerup",reset);
    card.addEventListener("pointercancel",reset);
  });

  /* Turkusowe czasteczki swiatla reagujace na ruch */
  var canvas=document.createElement("canvas");
  canvas.id="fx-particles";canvas.setAttribute("aria-hidden","true");
  document.body.appendChild(canvas);
  var ctx=canvas.getContext("2d");
  var W=0,H=0,dots=[],mx=-9999,my=-9999;
  function resize(){
    W=canvas.width=window.innerWidth;H=canvas.height=window.innerHeight;
    var n=Math.min(56,Math.max(22,Math.round(W/26)));
    dots=[];
    for(var i=0;i<n;i++)dots.push({
      x:Math.random()*W,y:Math.random()*H,r:.8+Math.random()*1.9,
      vx:(Math.random()-.5)*.22,vy:-.08-Math.random()*.24,
      a:.18+Math.random()*.5,ph:Math.random()*6.28});
  }
  resize();window.addEventListener("resize",resize);
  window.addEventListener("pointermove",function(e){mx=e.clientX;my=e.clientY;},{passive:true});
  var t=0;
  (function loop(){
    t+=.016;ctx.clearRect(0,0,W,H);
    dots.forEach(function(d){
      d.x+=d.vx+Math.sin(t+d.ph)*.08;d.y+=d.vy;
      var dx=d.x-mx,dy=d.y-my,dist=Math.sqrt(dx*dx+dy*dy);
      if(dist<110&&dist>1){d.x+=dx/dist*.7;d.y+=dy/dist*.7;}
      if(d.y<-6){d.y=H+6;d.x=Math.random()*W;}
      if(d.x<-6)d.x=W+6;if(d.x>W+6)d.x=-6;
      var tw=.65+.35*Math.sin(t*2+d.ph);
      ctx.beginPath();ctx.arc(d.x,d.y,d.r,0,6.283);
      ctx.fillStyle="rgba(2,251,254,"+(d.a*tw).toFixed(3)+")";
      ctx.shadowColor="rgba(1,222,232,.8)";ctx.shadowBlur=9;ctx.fill();ctx.shadowBlur=0;
    });
    requestAnimationFrame(loop);
  })();
})();
