function el(tag,cls,text){const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;}

function math(source, display=true, fallback=source){
  const target=el(display?'div':'span',display?'equation':'review-inline-math');
  try{
    katex.render(source,target,{displayMode:display,throwOnError:true,trust:false,strict:'ignore'});
  }catch{
    target.textContent=fallback;
    target.classList.add('latex-fallback');
  }
  return target;
}

// Older replies sometimes contain a TeX command without inline delimiters.
// Keep its arguments, scripts and arithmetic together, stopping at surrounding prose.
function bareMathEnd(text,start){
  const token=/[ \t]*(\\[A-Za-z]+|\\[,;!:%{} |]|\d+(?:\.\d+)?|[a-zA-Z](?![a-zA-Z])|[()\[\]{}_^=+*/<>|:-]|,)/y;
  const closing=[];
  let end=start, lastComplete=start;
  while(end<text.length){
    token.lastIndex=end;
    const match=token.exec(text);
    if(!match)break;
    const part=match[1];
    if(part==='{'){
      // A braced argument can contain nested commands or words (e.g. \\text).
      let level=1,i=token.lastIndex;
      for(;i<text.length && level && text[i]!=='\n';i++){
        if(text[i]==='\\')i++;
        else if(text[i]==='{')level++;
        else if(text[i]==='}')level--;
      }
      if(level)break;
      end=i;
    }else{
      if(part==='('||part==='[')closing.push(part==='('?')':']');
      if((part===')'||part===']')&&closing.pop()!==part)break;
      if(part==='}'||(part===','&&!closing.length))break;
      end=token.lastIndex;
    }
    if(!closing.length&&!/^[_^=+*/<>:,\-]$/.test(part))lastComplete=end;
  }
  return lastComplete;
}

function replyText(text='',tag='div',cls='selection-explanation'){
  const target=el(tag,cls);
  if(!text)return target;
  const pattern=/```([\s\S]*?)```|`([^`\n]+)`|\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)|\$\$([\s\S]*?)\$\$|\$([^$\n]+)\$|\\[A-Za-z]+/g;
  let start=0,match;
  while((match=pattern.exec(text))){
    target.append(text.slice(start,match.index));
    if(match[1]!==undefined||match[2]!==undefined){
      target.append(el(match[1]!==undefined?'pre':'code','',match[1]??match[2]));
    }else if(match[3]!==undefined||match[4]!==undefined||match[5]!==undefined||match[6]!==undefined){
      target.append(math(match[3]??match[4]??match[5]??match[6],match[3]!==undefined||match[5]!==undefined,match[0]));
    }else{
      const end=bareMathEnd(text,match.index);
      const equation=math(text.slice(match.index,end),false);
      target.append(equation);
      pattern.lastIndex=end;
      // Some saved messages have a closing inline delimiter without an opener.
      if(!equation.classList.contains('latex-fallback')&&text.startsWith('\\)',end))pattern.lastIndex+=2;
    }
    start=pattern.lastIndex;
  }
  target.append(text.slice(start));
  return target;
}
