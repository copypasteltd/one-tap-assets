/** Locale-independent raw UTF-16 code-unit order, matching ECMAScript string order.
 * Do not case-fold or normalize Unicode: distinct path spellings remain distinct. */
export function compareInventoryPath(a:string,b:string):number{return a<b?-1:a>b?1:0;}
export function orderedInventory<T extends{path:string}>(entries:readonly T[]):T[]{
 const ordered=[...entries].sort((a,b)=>compareInventoryPath(a.path,b.path));
 for(let n=1;n<ordered.length;n++)if(ordered[n-1]!.path===ordered[n]!.path)throw new Error('Duplicate inventory path: '+ordered[n]!.path);
 return ordered;
}
