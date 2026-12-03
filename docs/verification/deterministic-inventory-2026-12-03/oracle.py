import json,hashlib,pathlib,datetime,zipfile
root=pathlib.Path.cwd().resolve(); task=root/'runtime/checks/2026-12-03'
d=json.loads((task/'deterministic-inventory-oracle-final-input.json').read_text(encoding='utf-8'))
def encoded(v):return json.dumps(v,ensure_ascii=False,separators=(',',':')).encode('utf-8')
def ordered(xs):return sorted(xs,key=lambda v:v['path'].encode('utf-16-be','surrogatepass'))
for c in d['cases']:
 actual=ordered(c['input']); assert actual==c['expected']
 assert hashlib.sha256(encoded(actual)).hexdigest()==c['hash']
for key in ['files','runtime_contract_files','resource_files']:
 xs=d['source'][key]; assert ordered(xs)==xs
 assert len({v['path'] for v in xs})==len(xs)
 for f in xs: assert hashlib.sha256((root/f['path']).read_bytes()).hexdigest()==f['sha256']
assert hashlib.sha256(encoded(ordered(d['source']['files']))).hexdigest()==d['source']['source_set_hash']
result={'status':'PASS','checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'method':'INDEPENDENT_PYTHON_UTF16BE_FULL_PATH_ORDER_AND_SHA256','generated_cases':len(d['cases']),'source_files_verified':len(d['source']['files']),'source_set_hash':d['source']['source_set_hash'],'contracts_verified':len(d['source']['runtime_contract_files']),'resources_verified':len(d['source']['resource_files']),'no_unicode_normalization':True,'old_locale_order_variance_observed':len({json.dumps(x) for x in d['locale_demonstration'].values()})>1,'full_product_verified':False}
(task/'deterministic-inventory-oracle-final-result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print(json.dumps(result))
