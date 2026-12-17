# newrole.it: rozszerzenie Chrome

Wypełnia formularze aplikacyjne z Twoich danych, CV i bazy odpowiedzi, a wysłane aplikacje zapisuje w trackerze. Formularz zawsze wysyłasz sam. Gdy oglądasz ofertę, mówi, czy już aplikowano i jaki jest status. Na Twoim profilu LinkedIn pokazuje ocenę profilu i co w nim zmienić.

Rozszerzenie mówi po polsku albo po angielsku, według języka przeglądarki: po polsku w polskiej, po angielsku w każdej innej. Teksty są w `lib/copy.js`.

## Instalacja

Potrzebujesz Node 22 lub nowszego.

1. W głównym folderze repozytorium uruchom `npm run go`. To polecenie buduje też rozszerzenie.
2. Otwórz `chrome://extensions` i włącz „Tryb dewelopera”.
3. Kliknij „Załaduj rozpakowane” i wybierz folder `apps/reo-extension/.output/chrome-mv3`.

Po instalacji rozszerzenie otwiera `http://127.0.0.1:43123/setup?ext=installed`.

Jeśli masz starszą wersję załadowaną z folderu `extension/` (sprzed przeniesienia do `apps/reo-extension/`), usuń ją. Dla Chrome nowy folder to inne rozszerzenie, więc trzeba je połączyć od nowa.

## Budowanie

Rozszerzenie używa [WXT](https://wxt.dev/). Polecenia uruchamiasz z głównego folderu repozytorium:

- `npm run ext:build` buduje je od nowa. Potem kliknij „Odśwież” przy rozszerzeniu w `chrome://extensions`.
- `npm run ext:dev` uruchamia tryb deweloperski WXT. Załaduj wtedy folder `apps/reo-extension/.output/chrome-mv3-dev`.

Logika jest w `lib/` (zwykły JavaScript, moduły ES), a `entrypoints/` to cienkie opakowania dla WXT. Manifest powstaje z `wxt.config.ts`.

## Połączenie

Otwórz `http://127.0.0.1:43123/connect/extension` i kliknij „Połącz rozszerzenie”. Token możesz też utworzyć w Ustawieniach → Rozszerzenie Chrome i wkleić w opcjach rozszerzenia.

Na `/connect/extension` i `/setup` rozszerzenie mówi stronie, że jest zainstalowane: wysyła `newrole:hello` z polami `connected` i `version`, także w odpowiedzi na `newrole:ping`. Tokenu nigdy nie przekazuje stronie.

## Jak działa

- Na znanych ATS (Greenhouse, Lever, Ashby, Workable, Teamtailor, Recruitee, SmartRecruiters, Personio, Workday i inne) pokazuje panel „Wypełnij z newrole.it”.
- Na innych stronach kliknij „Wypełnij formularz na tej stronie” w popupie albo włącz „Działaj na wszystkich stronach”.
- Fioletowa ramka: wartość z profilu, CV albo bazy odpowiedzi. Żółta ramka: szkic AI, który trzeba sprawdzić.
- Do pola na CV trafia CV napisane pod tę ofertę, a gdy go nie ma, domyślne.
- List motywacyjny: gdy formularz ma na niego pole (tekst albo plik), aplikacja czyta całą ofertę i pisze list pod tę ofertę i firmę z Twojego CV, na wzór 3 ostatnich listów (z „Moich CV” i wysłanych w formularzach). Ofertę zna z indeksu albo czyta z jej adresu tak jak „Dodaj ofertę”, a wtedy list zostaje jako list tej oferty w newrole.it i panel ma do niego link. Gdy oferta ma już list, dostaje ten list. Gdy adresu nie da się przeczytać, list powstaje z tekstu otwartej strony i nigdzie się nie zapisuje. Pole tekstowe dostaje tekst przycięty do limitu pola, a pole na plik PDF, ale tylko gdy formularz nie ma pola tekstowego na list. Pisanie trwa dłużej, niż Chrome czeka na odpowiedź (30 s), więc rozszerzenie wypełnia resztę od razu i co 2 s pyta aplikację o list (`GET /api/ext/letter`), najdłużej 4 minuty. Pole na list polecający albo referencje (np. „Reference letter”, „Letter of recommendation”) nie dostaje listu motywacyjnego.
- Po wysłaniu formularza aplikacja zapisuje się w trackerze razem z pytaniami o pracę i Twoimi odpowiedziami, także z wcześniejszych kroków formularza. Podane wynagrodzenie trafia do osobnej kolumny. Automatyczne śledzenie wyłączysz w popupie.
- Poza znanymi ATS automatyczny zapis obejmuje tylko prawdziwy formularz albo okno, na stronie, której adres albo tytuł mówi o pracy (słowa takie jak „kariera”, „rekrutacja”, „job”). Plik do wgrania ani takie słowa w samym formularzu nie wystarczą: mają je też formularze, które aplikacją nie są. W pozostałych przypadkach użyj „Zapisz jako aplikację”.

## Dopasuj CV do otwartej oferty

Na stronie oferty panel newrole.it w prawym górnym rogu ma przycisk „Dopasuj CV”. Pokazuje się tam, gdzie strona podaje firmę i stanowisko (dane `JobPosting`, karta oferty na LinkedIn), oraz na ofertach, które już masz w newrole.it. Na innych stronach ten sam przycisk jest w popupie.

Po kliknięciu rozszerzenie wysyła adres otwartej karty (`POST /api/ext/tailor`). Aplikacja dodaje ofertę do Twoich ofert, tak jak „Dodaj ofertę”, i dopasowuje do niej Twoje domyślne CV, w języku oferty. Praca trwa w aplikacji, więc panel można zamknąć albo przejść na inną kartę. Panel pokazuje kolejne kroki, a na końcu wynik dopasowania, liczbę spełnionych wymagań koniecznych, do trzech braków, słowa kluczowe (ATS) przed i po oraz linki „Otwórz w edytorze” i „Panel dopasowania”.

- Oferta, która ma już dopasowane CV, pokazuje ten wynik od razu. Nic nie uruchamia się drugi raz; kolejną rundę robisz w panelu dopasowania w aplikacji.
- Zanim klikniesz, rozszerzenie nie woła modelu: pyta tylko, czy ta oferta jest już Twoja.
- Na portalu z ofertami (poza LinkedIn) rozszerzenie wysyła firmę, stanowisko i tekst oferty z otwartej strony, zanim aplikacja spróbuje czytać stronę sama. Powód: theprotocol.it odpowiada aplikacji kodem 403 (sprawdzone 2026-12-10), a aplikacja nie obchodzi blokady botów. Tekst to opis z danych `JobPosting` strony, a gdy go nie ma, główna część strony, do 12 000 znaków; zostaje jako Twoja kopia oferty i z niego powstaje CV.
- Na innych stronach, gdy aplikacja nie umie sama odczytać adresu, ale strona podaje firmę i stanowisko, oferta też trafia do Twoich ofert i na listę do aplikowania, z tekstem otwartej strony. Gdy strona ich nie podaje, panel daje link „Sprawdź ofertę w newrole.it”, gdzie sprawdzasz firmę, stanowisko i treść.

## Dodaj ofertę do newrole.it

Na stronie oferty kliknij w popupie „Dodaj tę ofertę do newrole.it”. Rozszerzenie wysyła tylko adres otwartej karty, a ofertę czyta aplikacja, tak jak „Dodaj ofertę” w Aplikacjach (`POST /api/ext/offer`): przez API systemu rekrutacji albo dane `JobPosting` strony, z zapisaniem całej treści dla Ciebie. Potem otwiera stronę tej oferty w aplikacji. Gdy strona nie ma danych strukturalnych, otwiera Aplikacje → „Do wysłania” z wklejonym linkiem, żebyś sprawdził firmę, stanowisko i treść przed dodaniem. Ofert z LinkedIn aplikacja nie czyta.

## Lista do aplikowania

Na listach ofert na justjoin.it, theprotocol.it i LinkedIn każda karta dostaje własne pole wyboru, a pasek „Dodaj zaznaczone oferty” wysyła zaznaczone do newrole.it. Rozszerzenie klika tylko własne pole i własny pasek, na stronie portalu niczego nie klika, nie wpisuje ani nie zmienia. Aplikacja dodaje oferty do Twoich ofert i dopasowuje do każdej CV w tle, więc kartę z listą możesz zamknąć. W popupie sekcja „Lista do aplikowania” pokazuje każdą ofertę ze stanem (czeka, dopasowuję, CV gotowe, może gotowe, potrzebny tekst oferty, nie udało się, nie rozpoczęto), linkiem do oferty i przyciskami „Otwórz w edytorze”, „Pobierz CV” i „Usuń z listy”. Przy wierszu „może gotowe” (CV innej oferty o tej samej firmie i stanowisku) oraz „nie rozpoczęto” jest „Dopasuj mimo to”. Przy nieudanym wierszu popup mówi, dlaczego, i ma przycisk „Spróbuj ponownie”. Gdy coś czeka albo jest w toku, popup pyta aplikację o listę co 5 s, dopóki jest otwarty. „Pobierz CV” jest też w panelu oferty, gdy oferta ma dopasowane CV, i w panelu formularza dla CV, które wybrało wypełnianie. Plik zapisuje rozszerzenie, bez nowych uprawnień.

Dopasowanie robi worker aplikacji. Domyślnie działa w serwerze Next. Możesz go uruchomić jako osobny proces: `npm run worker` (skrypt `apps/resume-engine-optimization/scripts/worker.ts`), a serwer uruchomiony z `TAILOR_WORKER=external` zostawia mu dopasowywanie CV.

LinkedIn, ostrożnie: zaznaczona karta trafia na listę z tytułem, firmą i adresem z karty, ze stanem „potrzebny tekst oferty”. Tekst oferty rozszerzenie wysyła dopiero wtedy, gdy sam otworzysz ofertę (panel szczegółów albo strona oferty) i opis jest na stronie cały. Działa to dla każdej oferty z listy w stanie „potrzebny tekst oferty”, także dodanej w innej karcie albo przed odświeżeniem strony: rozszerzenie pyta aplikację o listę, gdy zaczyna działać na stronie i gdy LinkedIn zmienia adres. Którą ofertę pokazuje panel, rozszerzenie wie tylko z adresu strony (`currentJobId=` albo `/jobs/view/…`). Niczego nie otwiera, nie przewija, nie klika (także „pokaż więcej”) i nie pobiera. Gdy opis jest zwinięty, przy pasku pojawia się prośba, żebyś go rozwinął. W oknie Easy Apply rozszerzenie niczego nie wypełnia i w oknie niczego nie zmienia: obok okna jest panel z przyciskiem „Pobierz CV”, a plik dołączasz sam.

Po „Aplikuj” na ofercie z listy rozszerzenie pamięta, którą ofertę z listy karta pokazuje (w `chrome.storage.session`, do 2 godzin), także dla kart otwartych z niej. Przy wypełnianiu formularza dołącza wtedy CV napisane pod tę ofertę, a panel mówi, pod którą.

## Panel boczny: wypełnianie, wskazówki i aplikacje w toku

Panel boczny Chrome otwierasz przyciskiem „Otwórz panel boczny” w popupie albo w panelu formularza na stronie. Zostaje otwarty, gdy przechodzisz między kartami, i zawsze pokazuje kartę, na którą patrzysz. Wymaga Chrome 116 lub nowszego.

- **Ta karta.** Firma i stanowisko, przycisk „Wypełnij formularz” i pola formularza w trzech grupach: szkice AI do sprawdzenia, puste wymagane pola i pozostałe. Kliknięcie pola przewija do niego stronę.
- **Jak odpowiadać.** Piszesz jak w czacie. Wiadomość bez wskazanego pola to wskazówka dla tej aplikacji, np. „oczekuję 25 000 zł na B2B, mogę zacząć od marca”: zostaje zapisana i szkice, które są już w formularzu, powstają od nowa jednym wywołaniem modelu. Z zaznaczonym „Pamiętaj to dla każdej aplikacji” wskazówka dotyczy wszystkich przyszłych formularzy. Gdy klikniesz pole w formularzu albo na liście w panelu, następna wiadomość dotyczy tylko tego pola („krócej”, „wspomnij o migracji”) i pole dostaje nową odpowiedź, także wtedy, gdy coś już w nim było. To jedyne miejsce, w którym rozszerzenie nadpisuje wartość pola, i tylko dla pola, które wskazałeś. Zapisane wskazówki możesz poprawić pod „Zapisane wskazówki”.
- **Aplikacje w toku.** Każda oferta z listy do aplikowania ze stanem CV, kartą, w której jest otwarta, i etapem formularza (otwarty, wypełniony ze szkicami do sprawdzenia, wysłany). „Aplikuj” otwiera ofertę w nowej karcie, która pamięta swoją ofertę; „Przejdź do karty” wraca do karty, w której formularz już czeka; „Pobierz CV” zapisuje plik. Niżej są formularze otwarte poza listą.
- **Samo wypełnianie.** Gdy karta pochodzi z oferty z listy do aplikowania (otwartej z panelu albo z portalu), formularz wypełnia się sam, raz na adres, bez klikania „Wypełnij”. Na innych stronach nic nie dzieje się samo. Przełącznik „Wypełniaj sam formularze ofert z listy” to wyłącza. Przycisku „Aplikuj” na portalu rozszerzenie nie klika i formularza nigdy nie wysyła: to zawsze robisz Ty.

Ze wskazówkami aplikacja nie bierze gotowej odpowiedzi z bazy odpowiedzi: model pisze szkic i widzi dawne odpowiedzi jako wzór, więc takie pola mają żółtą ramkę i trzeba je sprawdzić. Wskazówki są w `chrome.storage.local` (jedna dla wszystkich aplikacji i po jednej dla 100 ostatnich aplikacji), a rozmowa i stan kart w `chrome.storage.session`, czyli do zamknięcia przeglądarki. Aplikacja wskazówek nie zapisuje.

Plik CV napisanego pod ofertę ma w nazwie firmę, np. `Jan_Kowalski_CV_Acme.pdf`; CV ogólne nazywa się jak dotąd `Jan_Kowalski_CV.pdf`.

Otwieranie panelu z przycisku na stronie i samo wypełnianie nie zostały sprawdzone w żywym Chrome, tylko w testach z atrapą `chrome.*`.

## Status aplikacji na ofercie

Na ofertach na LinkedIn, justjoin.it, No Fluff Jobs, pracuj.pl, theprotocol.it, Bulldogjob i znanych ATS rozszerzenie pyta aplikację, czy już aplikowano. Po włączeniu „Działaj na wszystkich stronach” robi to też na innych stronach, np. karierach firm. Jeśli nie aplikowano, nic się nie pokazuje.

Na justjoin.it działa też wypełnianie własnego formularza (okno „Aplikuj”). Gdy oferta jest na liście do aplikowania, rozszerzenie zapamiętuje to dla karty (w `chrome.storage.session`, do 2 godzin, bez nowych uprawnień) i dla kart otwartych z niej, a przy wypełnianiu dołącza CV napisane pod tę ofertę i mówi, pod którą.

- **„Już aplikowano na tę ofertę”:** ten sam adres oferty, także gdy to inny adres tej samej oferty na LinkedIn albo formularz zamiast opisu.
- **„Prawdopodobnie już aplikowano na tę ofertę”:** inny adres, ale ta sama firma i stanowisko, które brzmi tak samo. Tak znajdziesz ofertę oglądaną na LinkedIn, jeśli aplikacja poszła przez ATS firmy. Panel pokazuje, z którą aplikacją ją powiązał, więc łatwo to sprawdzić.
- **„W tej firmie już aplikowano”:** ta sama firma, inne stanowisko.

Panel w prawym górnym rogu pokazuje status, etap, datę wysłania, następny krok i link do aplikacji w trackerze. Krzyżyk chowa go dla tej oferty do końca sesji karty. Na ikonie rozszerzenia jest ✓ w kolorze statusu albo kropka przy innym stanowisku w tej firmie, a ten sam tekst co w panelu widać po najechaniu i w popupie. Przełącznik „Pokazuj na ofertach, czy już aplikowano” w popupie to wyłącza.

Firmę i stanowisko rozszerzenie czyta z danych `JobPosting` na stronie, a na LinkedIn z karty oferty na stronie publicznej albo z tytułu okna. Układ tytułu okna po zalogowaniu („Rola | Firma | LinkedIn”) to założenie niepotwierdzone na żywej stronie; jeśli jest inny, zostaje dopasowanie po adresie. Na znanych ATS wysyła tytuł okna, a aplikacja czyta firmę także z adresu, w tym z `companyName=` w adresach z list LinkedIn. Sprawdzanie nie woła modelu. Gdy aplikacja jest wyłączona, panelu po prostu nie ma; powód zobaczysz w popupie.

Jak porównywane są nazwy:

- **Firma:** formy prawne, „Polska”, „Careers at”, „- English”, nawiasy i pisownia się nie liczą. Resztę zna mapa firm w tabeli `CompanyAlias`: nazwy z indeksu, identyfikatory tablic ATS z indeksu (np. `realtimeboardglobal` to Miro) i `config/company-aliases.ts`. Każdy wpis tej listy ma źródło, którego treść została sprawdzona, a wpisu bez źródła nie ma (np. „LiveChat Software” to „Text” według text.com). Worker uzupełnia mapę co godzinę o nowe firmy. Zły wiersz wyłączysz na stałe, ustawiając mu `confidence` na 0. Nazwa, która tylko zaczyna inną („Swift Harbor” i „Swift Harbor Solutions”), liczy się tylko razem ze zgodnym stanowiskiem, a panel mówi wtedy, że nazwa firmy jest podobna.
- **Stanowisko:** według tych samych zasad co deduplikacja ofert (`apps/resume-engine-optimization/packages/matching`): liczą się słowa i poziom, a nie liczą się płeć, miasto, tryb pracy ani numer rekrutacji. „Developer”, „Programista” i „Software Engineer” są tu traktowane jak to samo słowo. „Senior” i „Junior” tej samej roli to różne stanowiska, a brak poziomu po jednej stronie niczego nie przekreśla.
- **Strona zamiast firmy:** gdy w aplikacji albo na ofercie firmą jest sam portal (np. „LinkedIn” na linkedin.com), taka nazwa nie bierze udziału w porównaniu.

## Ocena profilu LinkedIn

Otwórz swój profil (`linkedin.com/in/…`). Rozszerzenie poznaje go po przyciskach edycji, po adresie `/in/me/` albo po tym, że już go oceniało, czyta sekcje widoczne na stronie (nagłówek, „O mnie”, doświadczenie, wykształcenie, umiejętności, certyfikaty, języki) i wysyła je do aplikacji. Aplikacja zapisuje je jako Twój aktualny profil LinkedIn i ocenia go w skali 0–100 tak samo jak audyt CV: brakujące słowa kluczowe policzone z ofert w Twoich zapisanych wyszukiwaniach, ogólniki, niewidoczny poziom roli, luki w datach oraz forma. Panel w rogu strony pokazuje ocenę, zmianę od poprzedniej oceny, najważniejsze zmiany z gotowym tekstem do wklejenia („Kopiuj”), „Pokaż” przewija do sekcji na stronie, a niżej są frazy, których oferty dla Ciebie oczekują. Ocena jest też na ikonie rozszerzenia.

Ocena uruchamia się sama, gdy otworzysz swój profil, i powtarza po każdej zmianie, gdy strona przestanie się zmieniać. Profil bez zmian dostaje zapisaną ocenę bez wołania modelu. Przełącznik „Oceniaj mój profil LinkedIn, gdy go otworzę” w popupie to wyłącza; zostaje przycisk „Oceń ten profil LinkedIn” w popupie i „Oceń ponownie” w panelu. Czytane są tylko wpisy widoczne na stronie profilu, bez tych schowanych pod „Pokaż wszystkie”. Rozszerzenie niczego na LinkedIn nie klika, nie wpisuje ani nie zmienia i nie czyta cudzych profili.

## Mail z Gmaila

Gdy firma odpisze, otwórz ten mail w Gmailu, kliknij ikonę rozszerzenia i „Użyj tego maila w aplikacji”. Aplikacja odczyta, co mail mówi (kolejny etap, zadanie, odrzucenie…), podpowie aplikację i nowy status, a Ty je poprawisz i zapiszesz. Temat trafia na oś czasu, a zmianę statusu cofniesz na liście aplikacji. W długim wątku zaznacz fragment, o który chodzi.

Rozszerzenie nie ma uprawnień do Gmaila: skrypt trafia do karty dopiero po kliknięciu, przez `activeTab`, i czyta tylko otwartą wiadomość. Nic w skrzynce nie zmienia. Selektory Gmaila (`h2.hP`, `span.gD[email]`, `span.g3[title]`, `div.a3s`) nie zostały sprawdzone na żywej stronie; gdy zawiodą, popup powie, czego nie widzi. Szczegóły: [apps/resume-engine-optimization/docs/product/plan-gmail.md](../resume-engine-optimization/docs/product/plan-gmail.md).

## Co wysyła

Tylko do Twojej aplikacji (domyślnie `127.0.0.1:43123`):

- Przy wypełnianiu: etykiety pól formularza, adres i tytuł strony oraz do 12 000 znaków tekstu strony. Gdy ta karta pokazywała ofertę z listy do aplikowania albo otworzyłeś ją z karty z taką ofertą, także identyfikator tej oferty w newrole.it (`jobHint`), żeby pole na plik dostało CV dopasowane do niej; rozszerzenie pamięta go dla karty najwyżej 2 godziny. Gdy formularz ma pole na list motywacyjny, aplikacja czyta ofertę spod tego adresu sama (API systemu rekrutacji albo dane `JobPosting` strony, z limitem odczytów linków na godzinę).
- Przy wypełnianiu, gdy masz zapisane wskazówki w panelu bocznym: także ich tekst (dla każdej aplikacji i dla tej jednej), do 4000 znaków.
- Gdy w panelu bocznym prosisz o napisanie jednego pola od nowa: adres, tytuł i tekst strony, etykietę i opcje tego pola, Twoje polecenie, zapisane wskazówki i to, co pole teraz zawiera. Zawartości pola z danymi kontaktowymi nie wysyła.
- Po wysłaniu aplikacji: adres, tytuł i tekst strony oraz odpowiedzi na pytania o pracę, w tym podane wynagrodzenie, okres wypowiedzenia i datę rozpoczęcia. Danych kontaktowych, linków do profili i plików nie wysyła.
- Sprawdzenie „już aplikowano”: adres otwartej strony oraz firma i stanowisko, jeśli strona je podaje (na znanych ATS tytuł okna). Dzieje się to na znanych ATS i portalach z ofertami, a przy zgodzie na wszystkie strony także na innych. Na LinkedIn tylko na stronach ofert (`/jobs/view/…` albo `currentJobId=` w adresie), nigdy na profilach, w feedzie ani w wiadomościach.
- Po kliknięciu „Dodaj tę ofertę do newrole.it”: adres otwartej karty. Ofertę czyta aplikacja.
- Po kliknięciu „Dopasuj CV”: adres otwartej karty i język przeglądarki (pl albo en). Ofertę czyta aplikacja. Gdy aplikacja zna ofertę z LinkedIn, ale nie ma jej tekstu, nic się nie uruchamia: oferta trafia na listę do aplikowania, a panel prosi, żebyś otworzył ją w panelu obok wyników wyszukiwania. Pytanie, czy oferta jest już Twoja, idzie razem ze sprawdzeniem „już aplikowano” i niesie tylko adres strony.
- Po kliknięciu „Dopasuj CV” na portalu z ofertami (poza LinkedIn) albo na stronie, której aplikacja nie umie sama odczytać: adres, firmę i stanowisko ze strony oraz tekst oferty z tej strony.
- Gdy otworzysz ofertę z listy do aplikowania, która czeka na tekst (portal odmówił aplikacji odczytu): adres i tekst oferty z tej strony, raz. Na LinkedIn dzieje się to tylko tak, jak opisano niżej.
- Po kliknięciu „Dodaj zaznaczone oferty” na liście ofert: adres, tytuł i firma każdej zaznaczonej karty, po 25 w jednym żądaniu. Z listy rozszerzenie nie wysyła treści ofert. Ofertę z justjoin.it albo theprotocol.it aplikacja próbuje przeczytać sama, raz, gdy zadanie w tle dopasowuje do niej CV (z limitem odczytów linków na godzinę), i nie zapisuje tak odczytanej treści. Gdy portal odmówi (theprotocol.it odpowiada 403), CV nie powstaje na ślepo: oferta dostaje stan „potrzebny tekst oferty” i czeka, aż otworzysz jej stronę. Ofert z LinkedIn aplikacja nie czyta.
- Na LinkedIn, dla oferty z listy, którą sam otworzysz: adres i tekst tej oferty z otwartego panelu. Nic z innych miejsc LinkedIn.
- Na Twoim profilu LinkedIn: adres profilu i tekst jego sekcji widoczny na stronie. Nic z innych stron LinkedIn ani z cudzych profili.
- W Gmailu, tylko po kliknięciu „Użyj tego maila w aplikacji”: nadawcę, temat, datę, identyfikator i tekst jednej otwartej wiadomości (albo tylko zaznaczony fragment). Po potwierdzeniu wysyła wybraną aplikację i status, już bez tekstu.

Haseł, pól ukrytych, numerów kart, PESEL, pól EEO (płeć, rasa, niepełnosprawność, wiek, data urodzenia, zaimki) i zgód rozszerzenie nie wypełnia i nie wysyła.

Model językowy działa po stronie aplikacji, przez Twoją licencję Claude. Token jest w `chrome.storage.local` i widzi go tylko service worker rozszerzenia. Unieważnisz go w Ustawieniach.

## Test lokalny

`test/form.html` to strona udająca formularz Greenhouse. API przyjmuje tylko adresy http(s), więc podaj ją przez serwer zamiast otwierać jako plik:

```bash
cd apps/reo-extension/test && python3 -m http.server 8765
```

Otwórz `http://127.0.0.1:8765/form.html` i kliknij „Wypełnij formularz na tej stronie” w popupie. Po wysłaniu formularza w trackerze pojawi się aplikacja „Acme Robotics”. Usuń ją po teście.
