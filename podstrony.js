(function(){
  var m=window.SVOJO_ASSETS||{};
  document.querySelectorAll("img[data-asset]").forEach(function(im){
    var u=m[im.getAttribute("data-asset")];
    if(u){im.src=u;}
  });
  var fine=window.matchMedia&&window.matchMedia("(hover:hover) and (pointer:fine)").matches;
  var reduced=window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if(!fine||reduced)return;
  document.querySelectorAll(".tilt").forEach(function(card){
    card.addEventListener("pointermove",function(e){
      var r=card.getBoundingClientRect();
      var x=(e.clientX-r.left)/r.width-.5, y=(e.clientY-r.top)/r.height-.5;
      card.style.transform="perspective(900px) rotateY("+(x*7).toFixed(2)+"deg) rotateX("+(-y*7).toFixed(2)+"deg) translateY(-3px)";
    });
    card.addEventListener("pointerleave",function(){card.style.transform="";});
  });
})();
