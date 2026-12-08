const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('index.html','utf8');
const context=vm.createContext({URL});
vm.runInContext(source.slice(source.indexOf('  function normalizeBarcode('),source.indexOf('  function clearBarcodeLookup(')),context);
const {normalizeBarcode,barcodeVariants,barcodeKey,catalogReleaseRows,catalogFormat}=context;
test('validated barcode and equivalent UPC/EAN forms',()=>{
 assert.equal(normalizeBarcode('0 36000-29145 2'),'036000291452');
 assert.equal(normalizeBarcode('036000291453'),'');assert.equal(normalizeBarcode('abc'),'');
 assert.equal(barcodeKey('036000291452'),barcodeKey('0036000291452'));
 assert.deepEqual(Array.from(barcodeVariants('036000291452')),['036000291452','0036000291452']);
});
test('release results require actual matching barcode and valid ID; preserve release data',()=>{
 const release={id:'76df3287-6cda-33eb-8e9a-044b5e15ffdd',title:'Test',barcode:'0036000291452',date:'1999-01-01',country:'JP',media:[{format:'CD'}],'artist-credit':[{name:'Artist'}],'label-info':[{label:{name:'Label'},'catalog-number':'123'}]};
 const rows=catalogReleaseRows({releases:[release,{...release,barcode:'4006381333931'},{...release,id:'bad'}]},'036000291452');
 assert.equal(rows.length,1);assert.equal(rows[0].artist,'Artist');assert.equal(rows[0].label,'Label');assert.equal(rows[0].format,'CD');assert.equal(rows[0].year,'1999');assert.match(rows[0].cover,/front-250$/);
});
test('media formats and unknown type',()=>{for(const [x,y] of [['12" Vinyl','LP'],['Blu-ray','BLURAY'],['DVD-Video','DVD'],['Cassette','CASSETTE'],['Digital Media','']])assert.equal(catalogFormat([{format:x}]),y);});
test('barcode and cover workflows are wired to existing save and do not auto-write',()=>{
 assert.match(source,/featured_tracks,barcode'\)/);assert.match(source,/a\.barcode=barcode/);
 const lookup=source.slice(source.indexOf('  async function searchBarcodeCatalog('),source.indexOf('  function updateEditorFields()'));
 assert.doesNotMatch(lookup,/state\.client\.(from|rpc|storage)/);
 assert.match(lookup,/new DataTransfer/);assert.match(lookup,/confirm\('실제 소장 판본/);
 assert.match(source,/id="missingCoverButton"/);assert.match(source,/addEventListener\('click',nextMissingCover\)/);
});
