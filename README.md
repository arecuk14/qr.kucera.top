# QR modely – qr.kucera.top

Soukromý web: nahraješ STEP nebo GLB, dostaneš stálý QR kód a v telefonu si model otočíš, změříš a promítneš v AR 1:1.

## Architektura (2 služby, obě zdarma)

```
 PC (Chrome/Edge)                      Supabase (zdarma)
 ┌──────────────────────┐   přihlášení ┌──────────────────────────┐
 │ qr.kucera.top        │ ───────────▶ │ Auth (e-mail + heslo)    │
 │  • STEP → GLB přímo  │   tabulka    │ Postgres: tabulka parts  │
 │    v prohlížeči      │ ───────────▶ │  (jen pro přihlášené)    │
 │    (OpenCascade WASM)│   soubor     │ Storage: bucket "models" │
 │  • QR kód (PNG)      │ ───────────▶ │  SOUKROMÝ                │
 └──────────────────────┘              └──────────────────────────┘
         ▲ statické soubory                        │ podepsaný odkaz (6 h)
 Cloudflare Pages (zdarma)                         ▼
                                       Telefon: /v/<díl> → <model-viewer>
                                       otáčení · měření · AR (Android + iPhone)
```

- **Frontend:** čisté HTML + JavaScript, bez buildu (nic se neinstaluje, nic se nekompiluje).
- **Převod STEP → GLB:** běží v prohlížeči při nahrávání (OpenCascade přes `occt-import-js`).
  Výsledek je stejný jako na serveru (GLB v metrech = 1:1), ale není potřeba žádný server,
  který by se musel platit, aktualizovat a hlídat.
- **Hosting:** Cloudflare Pages (zdarma, HTTPS automaticky).
- **Databáze, přihlášení, úložiště:** Supabase Free (500 MB DB, 1 GB souborů, max. 50 MB na soubor).

## Struktura

```
qr.kucera.top/
├── start.command            ← dvojklik = lokální vyzkoušení
├── publish.sh               ← sestaví web/ do docs/ a nasadí (GitHub Pages z main /docs)
├── docs/                    ← sestavený web (negenerovat ručně)
├── supabase/schema.sql        ← jednou spustit v Supabase
└── web/                       ← celý tenhle adresář se nahraje na Cloudflare Pages
    ├── index.html
    ├── config.js              ← sem vyplníš URL a klíč Supabase
    ├── styles.css
    ├── _headers               ← noindex + cache
    ├── js/
    │   ├── app.js             ← přihlášení + směrování (/ a /v/<díl>)
    │   ├── dashboard.js       ← přehled, nahrávání, revize, QR okno
    │   ├── viewer.js          ← 3D prohlížeč, měření, AR
    │   ├── convert.js         ← STEP → GLB, kontrola jednotek GLB
    │   ├── qr.js              ← QR kód, kopírování do schránky, stažení
    │   ├── supabase.js
    │   └── ui.js
    └── vendor/occt/           ← OpenCascade (WASM) pro čtení STEP
```

---

# Návod krok za krokem

## Krok 1 – Supabase (databáze, přihlášení, úložiště)

1. Jdi na <https://supabase.com> → **Start your project** → přihlas se (třeba přes GitHub).
2. **New project**
   - Name: `qr-modely`
   - Database Password: vygeneruj a ulož si (pro tuhle appku ho už nebudeš potřebovat)
   - Region: **Central EU (Frankfurt)**
   - Plán: **Free** → **Create new project** (chvíli trvá).
3. Vlevo **SQL Editor** → **New query** → zkopíruj celý obsah `supabase/schema.sql` → **Run**.
   Má se objevit „Success. No rows returned“.
   - Kontrola: vlevo **Storage** → je tam bucket `models` se štítkem *Private*.
4. **Vypni veřejnou registraci** (aby si účet nemohl založit kdokoliv):
   **Authentication → Sign In / Providers** (případně *Settings*) → **Allow new users to sign up** = **vypnuto** → Save.
   U providera **Email** nech zapnuté přihlášení e-mailem.
5. **Vytvoř si uživatele:** **Authentication → Users → Add user → Create new user**
   - e-mail + heslo, zaškrtni **Auto Confirm User** → Create.
   - Stejně přidáš kolegy z dílny (nebo jim dej jeden společný „dílenský“ účet).
6. **Opiš si klíče:** **Project Settings → API** (nebo *API Keys*):
   - **Project URL** – např. `https://abcdxyz.supabase.co`
   - **anon public** klíč (starší, začíná `eyJ…`) **nebo** **Publishable key** (`sb_publishable_…`) – funguje obojí.
   - ⚠️ **Nikdy** nepoužívej `service_role` / `secret` klíč – ten do webu nepatří.
7. **Authentication → URL Configuration** → **Site URL**: `https://qr.kucera.top` → Save.

### Délka přihlášení (požadavek „30 dní“)
Supabase si relaci drží v prohlížeči a sama ji obnovuje. Na Free tarifu **refresh token nevyprší**,
takže telefon zůstane přihlášený, dokud se neodhlásíš (nebo nesmažeš data prohlížeče) – tedy i déle
než 30 dní. Pokud bys chtěl naopak relace omezit, jde to v **Authentication → Sessions** (placený tarif).

> Tip: QR kód naskenuj **vestavěným fotoaparátem** a otevři v Safari/Chrome. Některé
> čtečky QR otevírají odkazy ve vlastním mini‑prohlížeči, který přihlášení nepamatuje.

## Krok 2 – Vyplň konfiguraci

Otevři `web/config.js` a doplň:

```js
SUPABASE_URL: 'https://abcdxyz.supabase.co',
SUPABASE_ANON_KEY: 'eyJhbGciOi…',   // anon nebo publishable klíč
PUBLIC_BASE_URL: 'https://qr.kucera.top',
```

## Krok 3 – (volitelné) vyzkoušej to na svém počítači

⚠️ `web/index.html` **neotevírej dvojklikem** – z adresy `file://` prohlížeč nespustí JavaScript (stránka by ukázala jen upozornění).

Místo toho **dvojklikni na `start.command`** (v kořeni projektu). Otevře se Terminál s malým lokálním serverem
a prohlížeč na <http://localhost:5173>. Vypneš ho zavřením okna Terminálu.

- Kdyby macOS hlásil, že soubor nelze otevřít: pravým tlačítkem → **Otevřít** → **Otevřít**.
- Kdyby chyběl Python: v Terminálu spusť `xcode-select --install`.
- Kopírování obrázku do schránky funguje na `localhost` i na HTTPS.

## Krok 4 – Nasazení na Cloudflare Pages

1. Účet na <https://dash.cloudflare.com> (zdarma).
2. **Workers & Pages → Create → záložka Pages → Upload assets** (Direct Upload).
3. Project name: `qr-modely` → **Create project**.
4. Přetáhni **obsah složky `web/`** (nebo celou složku `web`) → **Deploy site**.
5. Dostaneš adresu `https://qr-modely.pages.dev` – otevři ji a vyzkoušej přihlášení.

> Žádný `404.html` v projektu není schválně – Cloudflare pak všechny adresy typu
> `/v/drzak-motoru` obslouží souborem `index.html` (SPA režim).

**Aktualizace webu později:** projekt → **Create new deployment** → znovu přetáhnout složku `web`.
(Na data v Supabase to nemá vliv.)

## Krok 4b – Alternativa: hosting na GitHub Pages (místo Cloudflare)

Repozitář **arecuk14/qr.kucera.top** má jen větev **`main`**:
- `web/` – zdrojové soubory webu (tady se upravuje),
- `docs/` – sestavený web, který GitHub Pages zveřejňuje (*Settings → Pages → Deploy from a branch → `main` / `/docs`*).
  Nic v ní ručně neměň – vytváří ji `publish.sh` (přidá `404.html` pro adresy `/v/<díl>`, `.nojekyll`, `CNAME`
  a skripty do verzované složky `js-<verze>/`).

**Aktualizace webu po změně:**
```bash
cd ~/Downloads/qr.kucera.top
git add . && git commit -m "popis změny" && git push   # uloží zdrojový kód
./publish.sh                                             # sestaví docs/, commitne a nahraje – za minutu je venku
```

Nastavení (už provedeno): *Settings → Pages → Source: Deploy from a branch → `main` / `/docs`*,
*Custom domain:* **`www.qr.kucera.top`** (HTTPS certifikát vydán, *Enforce HTTPS* zapnuto).

**Doména se bere z `web/config.js` → `PUBLIC_BASE_URL`.** Na tu adresu vedou QR kódy a stejnou doménu
`publish.sh` nastaví GitHub Pages – musí sedět i s DNS.

**DNS u Spaceship** (správce domény kucera.top):

| Typ | Host | Hodnota | Stav |
|-----|------|---------|------|
| CNAME | `www.qr` | `arecuk14.github.io` | ✅ hotovo – web běží na `https://www.qr.kucera.top` |
| CNAME | `qr` | `arecuk14.github.io` | volitelné – jen pokud chceš kratší adresu bez `www` |

Chceš kratší `qr.kucera.top` (bez www)? Přidej druhý záznam, počkej, až se projeví (`dig qr.kucera.top`),
pak v `web/config.js` nastav `PUBLIC_BASE_URL: 'https://qr.kucera.top'`, spusť `./publish.sh` a v *Settings → Pages*
počkej na nový certifikát. QR kódy se adresou z configu generují vždy znovu – už vytištěné kódy ale vedou
na adresu, která v nich byla.

Poznámky:
- Repozitář je veřejný (GitHub Pages na free účtu). V kódu nejsou tajemství – anon klíč Supabase je veřejný,
  data chrání přihlášení + RLS a modely jsou v soukromém úložišti Supabase.
- Web počítá s během v kořeni domény (`https://www.qr.kucera.top/`), adresa `arecuk14.github.io/qr.kucera.top/` nefunguje.
- Adresy `/v/<díl>` vrací technicky stav 404 – prohlížeče ani čtečky QR to neřeší.
- `_headers` GitHub ignoruje (noindex je i v `index.html` – jen říká vyhledávačům, ať stránku neindexují; načtení nijak neomezuje).
- Náhled nasazení bez nahrání: `./publish.sh --out /tmp/nahled`.
- Chceš automatické nasazení po každém `git push`? Spusť v Terminálu `gh auth refresh -h github.com -s workflow`
  a přidej workflow pro GitHub Pages (GitHub Actions).

## Krok 5 – Připojení domény qr.kucera.top

V projektu na Cloudflare Pages: **Custom domains → Set up a custom domain** → `qr.kucera.top` → Continue.

- **Pokud DNS domény kucera.top spravuje Cloudflare:** potvrď **Activate domain**, záznam se vytvoří sám.
- **Pokud je DNS jinde** (Wedos, Forpsi, Active24, GitHub…): u svého registrátora přidej DNS záznam

  | Typ | Název / Host | Hodnota | TTL |
  |-----|--------------|---------|-----|
  | CNAME | `qr` | `qr-modely.pages.dev` | výchozí |

  Pak se vrať do Cloudflare a počkej, až se doména ověří (obvykle 5–30 min, max. 24 h).
  HTTPS certifikát se vystaví automaticky.

Hlavní web `kucera.top` zůstává beze změny – měníš jen subdoménu `qr`.

## Krok 6 – Kontrola, že vše funguje

1. Na PC otevři `https://qr.kucera.top`, přihlas se.
2. Přetáhni díl (.sldprt / STEP) → objeví se **rozměry v mm** – porovnej s výkresem.
3. Klikni **Nahrát a vytvořit QR kód** → otevře se okno s QR.
4. **Kopírovat obrázek** → v SolidWorksu ve výkresu **Ctrl+V** → obrázek zmenši na požadovanou velikost
   (pro spolehlivé čtení aspoň cca 20 × 20 mm na papíře).
5. Naskenuj QR telefonem → přihlas se (jen poprvé) → model, **Měřit**, **Zobrazit v AR**.
6. Soukromí: otevři odkaz v anonymním okně → musí chtít přihlášení. Soubory v bucketu nejsou veřejné;
   prohlížeč dostane jen dočasný podepsaný odkaz (platnost 6 hodin).

---

# Používání

| Co | Jak |
|----|-----|
| **Nový díl** | Přetáhnout `.sldprt`/`.step`/`.stp`/`.glb` → zkontrolovat název a rozměry → *Nahrát a vytvořit QR kód*. Odkaz je **náhodný** (např. `/v/k7m2x9q4w8ab`), tlačítkem ↻ jde vygenerovat jiný nebo ho přepsat vlastním. |
| **Veřejný model** | Zaškrtnout *Veřejný model* při nahrání, nebo přepínač **Veřejný** u dílu. Veřejný model se po naskenování QR zobrazí **bez přihlášení**; ostatní chtějí přihlášení. Jde kdykoli vypnout. |
| **Upravit** | Změna **názvu** i **odkazu**. Při změně odkazu zůstane starý odkaz funkční (už vytištěné QR kódy) – jde to vypnout, nebo staré odkazy zrušit úplně (např. když odkaz unikl). |
| **Nová revize** | U dílu *Nová revize* → přetáhnout nový soubor → *Nahrát novou revizi*. Odkaz i QR zůstávají, telefon ukáže nový model. Starý soubor se smaže. |
| **QR znovu** | U dílu *QR kód* → Kopírovat / Stáhnout PNG (s popiskem nebo bez). Okno ukazuje, jestli je model veřejný. |
| **.sldasm** | Sestavy nejdou – v SolidWorksu *Soubor → Uložit jako → STEP*. |
| **Smazání** | *Smazat* – QR kód na výkresech pak přestane fungovat |

### Doporučený export ze SolidWorksu
- **STEP AP214** (nejspolehlivější, nese i barvy). Jednotky si STEP nese sám → vždy 1:1.
- **GLB:** glTF standard je v metrech. Web velikost zkontroluje; když by díl vycházel větší než 10 m,
  bere soubor jako milimetrový a přepočítá ho. U GLB si můžeš jednotky vybrat ručně (*Automaticky / Metry / Milimetry*).
  Vždy zkontroluj zobrazené rozměry.

### Měření (jako *Měřit* v SolidWorksu)
*Měřit* → vyberte **1 nebo 2 prvky** – výsledek se spočítá sám podle toho, co jste vybrali.
Prvek se přichytí: **střed kružnice ◎**, **vrchol ▢**, **střed hrany ◇**, **hrana**, **rovinná / válcová plocha**.
Na telefonu: posuňte model pod **křížek** a klepněte **＋ Přidat prvek pod křížkem** (nebo klepněte přímo na model).

| Výběr | Co se změří |
|-------|-------------|
| 1 kružnice / oblouk | **Ø**, R, obvod / délka oblouku, směr osy |
| 1 válcová plocha (díra, čep) | **Ø**, R, délka podél osy, plocha |
| 1 hrana | **délka** + složky ΔX / ΔY / ΔZ |
| 1 rovina | plocha (mm²), ke které ose je kolmá |
| 1 bod | souřadnice X / Y / Z |
| 2 body / středy | **vzdálenost** + ΔX / ΔY / ΔZ (barevně v modelu) |
| 2 souosé kružnice | **hloubka díry / osová vzdálenost** |
| 2 kružnice s rovnoběžnou osou | vzdálenost středů, **rozteč os**, Ø obou |
| 2 rovnoběžné roviny | **tloušťka / vzdálenost rovin** |
| 2 roviny (různoběžné) | **úhel** + doplňkový úhel |
| rovina + válec | **vzdálenost osy od roviny**, k povrchu nejblíž / nejdál (např. vzdálenost díry od hrany) |
| 2 válce | **rozteč os**, mezera mezi povrchy, u souosých tloušťka stěny |
| bod + rovina / hrana / válec | **kolmá vzdálenost** |
| 2 hrany | vzdálenost rovnoběžných hran nebo **úhel** |
| hrana + rovina | vzdálenost nebo úhel |

Další nástroje v prohlížeči:
- **Řez** – rovina řezu v ose X / Y / Z s posuvníkem (⇄ otočí stranu). Tlačítkem **⟲** jde rovinu **natočit** kolem
  dvou zbylých os (−90° až +90°); ve výchozím stavu je natočení 0° a ovládání skryté. Řez je **vyplněný** (barevná
  plocha = materiál).
- **Měření v řezu** – obrys řezu se přichytává jako hrany: přímé hrany řezu, **kružnice děr** (při řezu kolmo na díru
  přesný střed a Ø – počítá se z válcové plochy, ne z obrysu sítě) a samotná **plocha řezu** jako rovina.
  Např. tloušťka stěny v řezu, vzdálenost díry od okraje v řezu, kolmá vzdálenost bodu od roviny řezu.
- **Rozměry** – obalové rozměry, **objem, povrch a hmotnost** (ocel, hliník, mosaz; orientačně ze sítě).
- **Pohledy** – Izometrie, Zepředu, Shora, Zprava, Zezadu.
- Výsledky jsou na setiny mm. Prvky ze STEP a .sldprt se počítají z přesných bodů na skutečných plochách
  (rovnoběžnost a kolmost se uznává do 0,2°).

### AR
- **Android:** Chrome + Google Play Services for AR (ARCore) – model se položí do prostoru přímo v prohlížeči.
- **iPhone/iPad:** Safari → AR Quick Look (USDZ se vytvoří automaticky z GLB).
- Měřítko je zamčené na **1:1** (`ar-scale="fixed"`), model nejde v AR zvětšit/zmenšit.
- Na telefonu je tlačítko vidět vždy; když AR nejde (starý telefon, chybí ARCore, odkaz otevřený uvnitř jiné aplikace),
  po klepnutí vysvětlí proč. Na PC se nezobrazuje.
- V AR samotném se neměří (běží v systémové aplikaci Androidu/iOS) – model je ale 1:1, takže jde přiložit metr.

---

# Složky

Díly jde řadit do **složek** (libovolně vnořených), jako v průzkumníku:
- **＋ Nová složka** vytvoří složku v právě otevřené složce; nahoře je navigace *Všechny díly › Výroba › Hřídele*.
- Nově nahraný díl se uloží do otevřené složky.
- **⋯** u složky: Otevřít, Přejmenovat, Přesunout, Smazat (obsah se **nesmaže** – přesune se o úroveň výš).
- **⋯** u dílu: Upravit, Nová revize, Přesunout, Smazat.
- **Přesun:** zaškrtnout díly/složky → *Přesunout…*, nebo na PC **přetáhnout myší** na složku či na navigaci nahoře.
- **Veřejnost celé složky:** přepínač *Veřejné* u složky zveřejní / skryje **všechny díly ve složce i podsložkách**
  najednou (napůl vybarvený = část dílů je veřejná) a nastaví výchozí stav pro díly nově nahrané do složky.
- Hromadně jde zaškrtnuté položky také zveřejnit, skrýt nebo smazat.
- Hledání hledá ve všech složkách a u výsledků ukazuje, ve které složce díl je.

# Zabezpečení neveřejných modelů

Ověřeno proti projektu Supabase s veřejným klíčem (ten, který je v `config.js` a vidí ho každý):
nepřihlášený **nevidí tabulku dílů ani složek, nevypíše soubory, nestáhne soubor a nenechá si podepsat odkaz**;
úložiště `models` není veřejné. Neveřejný model se stáhne jen přes dočasný podepsaný odkaz (platí 1 hodinu)
po přihlášení.

**Jen členové:** samotné přihlášení nestačí – účet musí být v tabulce `members`. Kdyby si někdo založil účet
(např. zapnutou registrací), k neveřejným modelům se nedostane a uvidí jen „Účet nemá přístup“.
Při prvním spuštění `schema.sql` se členy stanou všechny dosavadní účty.

⚠️ **Vypni registraci:** Supabase → **Authentication → Sign In / Providers → Allow new users to sign up = vypnuto.**
(V tvém projektu byla při kontrole zapnutá.) A zkontroluj v *Authentication → Users*, že tam nejsou cizí účty.

**Přidání kolegy:**
1. Supabase → *Authentication → Users → Add user* (e-mail + heslo, *Auto Confirm User*).
2. *SQL Editor* → `insert into public.members (user_id) select id from auth.users where email = 'kolega@firma.cz';`

**Odebrání přístupu:** `delete from public.members where user_id = (select id from auth.users where email = 'kolega@firma.cz');`
(nebo uživatele smazat v *Authentication → Users*).

# Veřejné modely a zabezpečení odkazů

- **Soukromý model** (výchozí): soubor je v soukromém úložišti `models`, telefon ho dostane jen po přihlášení přes
  dočasný podepsaný odkaz (6 h).
- **Veřejný model**: soubor se přesune do úložiště `public-models` pod **náhodný název (128 bitů)**. Nepřihlášený
  návštěvník zjistí adresu souboru jen přes funkci `get_public_part(odkaz)`, která vrátí **jen veřejný díl a jen
  podle přesného odkazu** – žádný seznam dílů ani souborů (tabulka i výpis úložiště jsou pro nepřihlášené zakázané).
- **Náhodné odkazy** mají 12 znaků z 32 (≈ 60 bitů, cca 10¹⁸ možností) – zkoušením je najít nejde.
  Vlastní čitelný odkaz (např. `drzak-motoru`) jde uhodnout snadno – u veřejných modelů ho web nedoporučuje.
- Neexistující i soukromý model se nepřihlášenému chovají stejně (výzva k přihlášení), takže z toho nejde poznat,
  jestli odkaz existuje.

⚠️ Po aktualizaci aplikace je potřeba **znovu spustit celý `supabase/schema.sql`** v Supabase (SQL Editor → Run).
Přidá tabulku složek `folders`, sloupce `folder_id`, `is_public`, `public_path`, `old_slugs`, úložiště `public-models`
a funkci `get_public_part`.
Soubor jde spustit opakovaně, stávající díly a odkazy zůstanou.

# Nahrání dílu .sldprt

**.sldprt stačí přetáhnout** – web ho převede sám, přímo v prohlížeči (soubor nikam neodchází), a pokračuje
jako u STEP: rozměry, název, adresa, QR kód. Funguje pro díly ze SolidWorksu 2015 a novějšího.

Jak to funguje (`web/js/sldprt.js`):
- .sldprt (2015+) je řada komprimovaných záznamů; web najde záznam `Contents/DisplayLists` a z něj
  **zobrazovací síť SolidWorksu rozdělenou po plochách** (stejné trojúhelníky, které kreslí SolidWorks).
- Vrcholy sítě leží přesně na skutečných plochách → rozměry, středy a průměry kružnic sedí
  (ověřeno: matice ISO 4034 M24 → 36,0 / 41,57 / 22,3 mm, kružnice Ø 24 / 26 / 36).
- Rozdělení na plochy = hrany a přichytávání při měření fungují jako u STEP.
- Barvy ze SolidWorksu se zatím nepřebírají (díl je šedý).
- Přesná geometrie Parasolid (`Contents/Config-0-Partition`) se nečte – k tomu je potřeba neveřejné schéma
  Parasolidu. Pro případný vlastní parser je připravené rozhraní `readExactBrep()`.

Když se díl přečíst nepodaří (velmi starý formát, chybí zobrazovací data, neznámá verze), web ukáže
**náhradní postup** přes převodník [innerscene.com](https://www.innerscene.com/tools/sldprt-to-step) (SLDPRT → STEP).
Sestavy (.sldasm) nepodporujeme – v SolidWorksu *Uložit jako → STEP*.

# Limity a náklady

| Služba | Zdarma | Poznámka |
|--------|--------|----------|
| Cloudflare Pages | neomezený provoz | — |
| Supabase Free | 1 GB souborů, 5 GB přenos/měsíc, 50 MB na soubor | stovky dílů bez problému |

⚠️ **Supabase Free projekt se po 7 dnech bez jakékoli aktivity uspí.** Data zůstanou, ale web nepojede,
dokud ho v dashboardu Supabase neprobudíš (*Restore project*). Při běžném používání se to nestane;
pokud web nebudeš týdny používat a potřebuješ jistotu, je to důvod pro Supabase Pro (25 $/měsíc).

# Řešení problémů

- **Adresa napsaná ručně (bez `https://`) nefunguje, ale „Visit site“ na GitHubu ano:** prohlížeč má uložené staré
  trvalé přesměrování (301) z doby, kdy byla na GitHubu nastavená doména bez `www`. Smaž data webu:
  *iPhone:* Nastavení → Safari → Pokročilé → Data webových stránek → vyhledat `kucera.top` → Smazat;
  *Chrome:* Nastavení → Ochrana soukromí → Vymazat údaje o prohlížení → „Obrázky a soubory v mezipaměti“ (Celé období).
  Trvale to vyřeší i DNS záznam `CNAME qr → arecuk14.github.io` (pak funguje i `qr.kucera.top` a GitHub přesměruje na `www`).

- **Stránka se nenačte / ukáže „Aplikace se nenačetla“:** stránka teď místo bílé obrazovky vždy napíše, co se stalo
  (*Technické podrobnosti*). Všechny knihovny jsou přímo na webu (`web/vendor/`), nic se nestahuje z cizích CDN,
  takže je neblokují blokátory obsahu. `publish.sh` při každém nasazení ukládá skripty do nové složky `js-<verze>/`,
  aby prohlížeč nesmíchal nové soubory se starými z mezipaměti.

- **„Stránku nelze otevřít, protože nelze nalézt server“ / Chrome nic nenačte:** adresa nemá DNS záznam. Zkontroluj, že
  QR kód (a adresa v prohlížeči) vede na doménu, která má záznam u Spaceship (`www.qr.kucera.top`). Když Chrome
  dál hlásí chybu, i když Safari funguje, má v mezipaměti starou odpověď: otevři `chrome://net-internals/#dns` →
  *Clear host cache*, případně v *Nastavení → Ochrana soukromí → Používat zabezpečené DNS* zkus jiného poskytovatele.

- **„Kopírovat obrázek“ nefunguje:** použij Chrome nebo Edge na `https://` (ne `http://`). Záloha: *Stáhnout PNG*
  a ve výkresu *Vložit → Obrázek*.
- **Velký STEP se převádí dlouho / spadne:** převod běží v počítači v prohlížeči; u velkých sestav exportuj
  jen potřebný díl, nebo v `web/js/convert.js` zvětši `linearDeflection` (např. `0.002` = hrubší síť, menší soubor).
- **Model v telefonu „nenalezen“ po přejmenování:** adresa (slug) se po vytvoření nemění – tak je to schválně,
  aby QR na výkresech vždy fungoval. Název dílu se v DB změnit dá (Supabase → Table Editor → `parts` → `name`).
- **Zapomenuté heslo:** Supabase → Authentication → Users → uživatele smazat a vytvořit znovu se
  stejným e-mailem (díly zůstanou, patří všem přihlášeným). Web schválně nemá vlastní obnovu hesla přes e-mail.

# Licence knihoven
three.js (MIT), @google/model-viewer (Apache‑2.0), supabase-js (MIT), qrcode (MIT),
occt-import-js (LGPL‑2.1) a OpenCascade (LGPL‑2.1 s výjimkou) – licence jsou ve `web/vendor/occt/`.
