import { test, expect } from '@playwright/test'
const key = 'un-soir-la-bas-upcoming-v1'
const fixture = JSON.stringify([{id:'fixture-trip',destination:'Kyoto synthétique',departure:'2099-04-12',endDate:'2099-04-13',plan:{ideas:[{id:'idea',text:'Envie synthétique'}],notes:'Note générale synthétique',stops:[{id:'stop-1',place:'Temple fictif',date:'2099-04-12',point:{lat:35,lon:135},notes:'Note étape synthétique',address:'Adresse fictive',booking:'Réservation fictive'}],options:[{id:'opt',title:'Repère sourcé fictif',place:'Kyoto',sourceUrl:'https://example.com/',verifiedAt:'2099-01-01',status:'estimated',conflict:false}],stay:{anchor:{name:'Centre fictif',latitude:35,longitude:135},places:[{id:'p1',name:'Repère séjour fictif',category:'activity',source:'manual',latitude:35,longitude:135}],days:[{id:'d1',title:'Journée fictive',placeIds:['p1'],locked:true}],daysCount:1}}}])
test.skip(!!process.env.EDITABLE, 'lecture seule : build Vercel')
test('programme lisible sans commandes liées', async ({page})=>{
 await page.addInitScript(({key,fixture})=>localStorage.setItem(key,fixture),{key,fixture}); await page.goto('/#plan/fixture-trip');
 await expect(page.getByText('Temple fictif').first()).toBeVisible(); await expect(page.getByText('Repère sourcé fictif')).toBeVisible();
 if (process.env.RED) { await expect(page.getByLabel('Notes de préparation')).toHaveValue('Note générale synthétique'); await expect(page.getByRole('button',{name:'Ajouter une envie'})).toBeVisible(); console.log('Précondition RED : note générale affichée dans le champ.'); }
 console.log('RED preconditions: étape et repère affichés; notes textarea=',await page.locator('textarea').count(),' ajouter=',await page.getByRole('button',{name:'Ajouter une envie'}).count());
 await expect(page.getByRole('button',{name:'Ajouter une envie'})).toHaveCount(0);
 await expect(page.getByText('Note générale synthétique')).toBeVisible(); await expect(page.locator('textarea')).toHaveCount(0); await expect(page.locator('a[href="#tools"]').last()).toBeVisible(); await expect(page.locator('.planner-controls button')).toHaveCount(0); await expect(page.locator('.route-editor form')).toHaveCount(0); await expect(page.locator('.planner-sourced-options button')).toHaveCount(0); await expect(page.getByText('Journée fictive').first()).toBeVisible();
 await page.locator('.route-stop-strip button').first().click(); await expect(page.getByLabel('Fiche de l’escale')).toContainText('Adresse fictive');
 await page.locator('.daily-stop summary').first().click(); await expect(page.getByText('Note étape synthétique').first()).toBeVisible();
 await expect(page.getByText('Repère séjour fictif').first()).toBeVisible(); await page.getByRole('button',{name:'Afficher la carte'}).click(); await expect(page.locator('.stay-map')).toBeVisible(); await expect(page.locator('.stay-composer').getByRole('button',{name:/Retirer|Garder|Recomposer|Verrouiller/})).toHaveCount(0); await page.context().setOffline(true); await page.locator('.route-stop-strip button').first().click(); await expect(page.getByLabel('Fiche de l’escale')).toContainText('Adresse fictive'); await page.context().setOffline(false); await expect(page.getByRole('button',{name:'Modifier cette étape'})).toHaveCount(0);
 expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(fixture);
});
test('carte historique lisible sans écriture',async({page})=>{
 await page.addInitScript(({key,fixture})=>localStorage.setItem(key,fixture),{key,fixture}); await page.goto('/#explore/fixture-trip');
 await expect(page.getByRole('button',{name:/Temple fictif/}).first()).toBeVisible();
 await expect(page.getByRole('link',{name:/Raconter/})).toHaveCount(0);
 await page.getByRole('button',{name:/Temple fictif/}).first().click(); await expect(page.getByLabel('Fiche du lieu')).toContainText('Note étape synthétique');
 await expect(page.getByRole('button',{name:'Garder cette envie'})).toHaveCount(0);
 expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(fixture);
});

test('lien de lecture du souvenir relié conservé',async({page})=>{
 const journals=JSON.stringify({version:1,journals:[{tripId:'fixture-trip',destination:'Kyoto synthétique',departure:'2099-04-12',chapters:[{id:'chapter-1',title:'Souvenir fictif',story:'Récit synthétique',memories:'',tone:'',status:'draft',coverId:'',media:[],plannedStep:{tripId:'fixture-trip',stepId:'stop-1',place:'Temple fictif'}}]}]});
 await page.addInitScript(({key,fixture,journals})=>{localStorage.setItem(key,fixture);localStorage.setItem('un-soir-la-bas-journals-v1',journals)},{key,fixture,journals});
 await page.goto('/#explore/fixture-trip'); const link=page.getByRole('link',{name:/Lire le souvenir/}).first(); await expect(link).toBeVisible(); await link.click(); await expect(page.getByText('Récit synthétique')).toBeVisible(); expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(fixture);
});

test('la préparation du transfert est accessible depuis le programme',async({page})=>{
  await page.addInitScript(({key,fixture})=>localStorage.setItem(key,fixture),{key,fixture}); await page.goto('/#plan/fixture-trip'); await page.locator('.planner a[href="#tools"]').click(); await expect(page.getByRole('heading',{name:'Préparer les deux fichiers d’un transfert'})).toBeVisible(); await expect(page.getByRole('button',{name:'Préparer un transfert (ZIP et JSON)'})).toBeVisible(); if (process.env.REFUGE) await expect(page.locator('a[href="/espace-local/"]')).toHaveCount(0); expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(fixture);
});

test('la bibliothèque en consultation ne propose que les parcours de lecture et de transfert', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(({ key, fixture }) => localStorage.setItem(key, fixture), { key, fixture })
  await page.reload()
  const library = page.getByTestId('upcoming-trips')
  await expect(library.getByRole('heading', { name: 'Kyoto synthétique' })).toBeVisible()
  await expect(library.getByRole('button', { name: 'Ouvrir la carte de Kyoto synthétique' })).toBeVisible()
  await expect(library.getByRole('button', { name: /Préparer un voyage|Modifier Kyoto|Retirer Kyoto/ })).toHaveCount(0)
  await library.getByRole('link', { name: 'Préparer un transfert' }).click()
  await expect(page.getByRole('heading', { name: 'Préparer les deux fichiers d’un transfert' })).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(fixture)
})
