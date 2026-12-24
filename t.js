const m={exports:{}};process.dlopen(m,__dirname+"/dist/native/hands.node");const n=m.exports,j=require("fs").readFileSync(__dirname+"/w.jpg");
(async()=>{for(const[w,x,y]of[["发送(S)",1100,752],["Send",945,752],["chat",140,76],["row",300,145],["empty",700,400],["draft",445,668]]){const t=Date.now();console.log(w,"=>",JSON.stringify(await n.read(j,x,y)),Date.now()-t+"ms")}
console.log("bad picture",await n.read(Buffer.from("x"),1,1));console.log("watch",n.watch(()=>{}),n.watch(null));})();
