#!/usr/bin/env python3
"""Welle 3: neue Songs (Welches Jahr? / Summ-Duell) und Zeitreise-Ereignisse.

Qualität vor Menge: Jeder Kandidat wird gegen Wikidata geprüft und bekommt eine
Quell-URL (englische bzw. deutsche Wikipedia, sonst Wikidata). Was sich nicht
eindeutig bestätigen lässt, fliegt raus — es wird nichts geraten.

Songs: Wikidata-Element mit passendem Titel, Interpret (P175) muss passen,
  Jahr = frühestes Veröffentlichungsdatum (P577). Weicht unser Jahr ab, wird
  der Song verworfen (Liste im Report), statt das Jahr „hinzubiegen".
Ereignisse: Ereignis-Artikel muss existieren, Jahr (P585/P580/P571/P577) muss
  zum Jahr im Text passen, Koordinaten kommen aus Wikidata (P625) des Orts-
  Artikels und dürfen höchstens MAX_KM von unseren abweichen.

Aufruf: python3 scripts/add-content-welle3.py [--write]
Ohne --write nur Report (.audit-work/content-welle3.json).
"""
from __future__ import annotations

import json
import math
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "packages/shared/src/data"
UA = {"User-Agent": "quizo-private-quiz/1.0 (content verification; non-commercial)"}
MAX_KM = 60

# (id, Titel, Interpret, Jahr, Schwierigkeit 1-3, Fakt, Wikipedia-Titel [en])
SONGS = [
    # 1950er
    ("song-tutti-frutti", "Tutti Frutti", "Little Richard", 1955, 2, "Der Song beginnt mit dem berühmten Ruf „A-wop-bop-a-loo-bop“.", "Tutti Frutti (song)"),
    ("song-blue-suede-shoes", "Blue Suede Shoes", "Carl Perkins", 1956, 3, "Elvis Presley machte den Song im selben Jahr mit seiner eigenen Version noch bekannter.", "Blue Suede Shoes"),
    ("song-great-balls-of-fire", "Great Balls of Fire", "Jerry Lee Lewis", 1957, 2, "Jerry Lee Lewis trug den Spitznamen „The Killer“.", "Great Balls of Fire"),
    ("song-diana", "Diana", "Paul Anka", 1957, 3, "Paul Anka stammt aus Kanada.", "Diana (Paul Anka song)"),
    ("song-la-bamba", "La Bamba", "Ritchie Valens", 1958, 2, "Das Lied ist ein mexikanisches Volkslied, das Valens als Rock-’n’-Roll-Nummer aufnahm.", "La Bamba (song)"),
    ("song-summertime-blues", "Summertime Blues", "Eddie Cochran", 1958, 3, "Eddie Cochran starb 1960 mit nur 21 Jahren nach einem Autounfall in England.", "Summertime Blues"),
    ("song-peggy-sue", "Peggy Sue", "Buddy Holly", 1957, 3, "Benannt nach der Freundin von Crickets-Schlagzeuger Jerry Allison.", "Peggy Sue"),
    ("song-volare", "Nel blu dipinto di blu (Volare)", "Domenico Modugno", 1958, 2, "Modugno gewann mit dem Lied 1958 das Festival von Sanremo.", "Nel blu, dipinto di blu"),
    ("song-heartbreak-hotel", "Heartbreak Hotel", "Elvis Presley", 1956, 2, "Es war Elvis Presleys erste Single bei der Plattenfirma RCA.", "Heartbreak Hotel"),
    ("song-wake-up-little-susie", "Wake Up Little Susie", "The Everly Brothers", 1957, 3, "Die Everly Brothers waren die Brüder Don und Phil Everly.", "Wake Up Little Susie"),
    ("song-marina", "Marina", "Rocco Granata", 1959, 2, "Rocco Granata wurde in Italien geboren und wuchs in Belgien auf.", "Marina (Rocco Granata song)"),
    # 1960er
    ("song-i-want-to-hold-your-hand", "I Want to Hold Your Hand", "The Beatles", 1963, 1, "Mit diesem Song gelang den Beatles der Durchbruch in den USA.", "I Want to Hold Your Hand"),
    ("song-my-girl", "My Girl", "The Temptations", 1964, 2, "Geschrieben haben ihn Smokey Robinson und Ronald White.", "My Girl (The Temptations song)"),
    ("song-dock-of-the-bay", "(Sittin’ On) The Dock of the Bay", "Otis Redding", 1968, 2, "Otis Redding nahm den Song wenige Tage vor seinem Tod bei einem Flugzeugabsturz auf.", "(Sittin' On) The Dock of the Bay"),
    ("song-respect", "Respect", "Aretha Franklin", 1967, 1, "Das Original stammt von Otis Redding; Aretha Franklins Version wurde zur Hymne.", "Respect (song)"),
    ("song-good-vibrations", "Good Vibrations", "The Beach Boys", 1966, 2, "Brian Wilson setzte im Song ein Electro-Theremin ein.", "Good Vibrations"),
    ("song-like-a-rolling-stone", "Like a Rolling Stone", "Bob Dylan", 1965, 3, "Mit gut sechs Minuten war der Song damals ungewöhnlich lang für eine Single.", "Like a Rolling Stone"),
    ("song-house-of-the-rising-sun", "The House of the Rising Sun", "The Animals", 1964, 2, "Das Lied ist ein traditioneller amerikanischer Folksong.", "The House of the Rising Sun"),
    ("song-mrs-robinson", "Mrs. Robinson", "Simon & Garfunkel", 1968, 2, "Bekannt wurde der Song durch den Film „Die Reifeprüfung“.", "Mrs. Robinson"),
    ("song-paint-it-black", "Paint It Black", "The Rolling Stones", 1966, 2, "Brian Jones spielt darin eine Sitar.", "Paint It Black"),
    ("song-purple-haze", "Purple Haze", "The Jimi Hendrix Experience", 1967, 3, "Jimi Hendrix spielte seine Gitarre als Linkshänder.", "Purple Haze"),
    ("song-ein-schiff-wird-kommen", "Ein Schiff wird kommen", "Lale Andersen", 1960, 3, "Das Lied stammt aus dem griechischen Film „Sonntags … nie!“.", "Ein Schiff wird kommen"),
    ("song-sugar-sugar", "Sugar, Sugar", "The Archies", 1969, 3, "The Archies waren eine Zeichentrick-Band aus einer TV-Serie.", "Sugar, Sugar"),
    # 1970er
    ("song-imagine", "Imagine", "John Lennon", 1971, 1, "Der Song erschien auf John Lennons gleichnamigem Album.", "Imagine (John Lennon song)"),
    ("song-le-freak", "Le Freak", "Chic", 1978, 3, "Geschrieben von Nile Rodgers und Bernard Edwards.", "Le Freak"),
    ("song-waterloo", "Waterloo", "ABBA", 1974, 1, "Der Song, mit dem ABBA den Eurovision Song Contest gewann.", "Waterloo (ABBA song)"),
    ("song-superstition", "Superstition", "Stevie Wonder", 1972, 2, "Das markante Riff spielt Stevie Wonder auf einem Clavinet.", "Superstition (song)"),
    ("song-heart-of-glass", "Heart of Glass", "Blondie", 1979, 2, "Sängerin der Band ist Debbie Harry.", "Heart of Glass (song)"),
    ("song-rasputin", "Rasputin", "Boney M.", 1978, 2, "Boney M. wurde vom deutschen Produzenten Frank Farian gegründet.", "Rasputin (song)"),
    ("song-smoke-on-the-water", "Smoke on the Water", "Deep Purple", 1972, 1, "Der Text erzählt vom Brand des Casinos in Montreux im Dezember 1971.", "Smoke on the Water"),
    ("song-ein-bett-im-kornfeld", "Ein Bett im Kornfeld", "Jürgen Drews", 1976, 2, "Eine deutsche Version von „Let Your Love Flow“ der Bellamy Brothers.", "Ein Bett im Kornfeld"),
    ("song-september", "September", "Earth, Wind & Fire", 1978, 2, "Gleich zu Beginn fragt der Song nach der „21st night of September“.", "September (Earth, Wind & Fire song)"),
    # 1980er
    ("song-sweet-dreams", "Sweet Dreams (Are Made of This)", "Eurythmics", 1983, 1, "Eurythmics sind Annie Lennox und Dave Stewart.", "Sweet Dreams (Are Made of This) (song)"),
    ("song-dont-you-forget-about-me", "Don’t You (Forget About Me)", "Simple Minds", 1985, 2, "Der Song stammt aus dem Film „Der Frühstücksclub“.", "Don't You (Forget About Me)"),
    ("song-purple-rain", "Purple Rain", "Prince and the Revolution", 1984, 2, "Titelsong des gleichnamigen Films mit Prince in der Hauptrolle.", "Purple Rain (song)"),
    ("song-major-tom", "Major Tom (völlig losgelöst)", "Peter Schilling", 1983, 2, "Der Song greift die Figur aus David Bowies „Space Oddity“ auf.", "Major Tom (Coming Home)"),
    ("song-da-da-da", "Da Da Da", "Trio", 1982, 2, "Trio stammte aus Großenkneten in Niedersachsen.", "Da Da Da"),
    ("song-sledgehammer", "Sledgehammer", "Peter Gabriel", 1986, 3, "Das berühmte Video entstand in Stop-Motion-Technik.", "Sledgehammer (Peter Gabriel song)"),
    ("song-with-or-without-you", "With or Without You", "U2", 1987, 2, "Der Song erschien auf dem Album „The Joshua Tree“.", "With or Without You"),
    ("song-under-pressure", "Under Pressure", "Queen & David Bowie", 1981, 2, "Eine Zusammenarbeit von Queen und David Bowie.", "Under Pressure"),
    # 1990er
    ("song-losing-my-religion", "Losing My Religion", "R.E.M.", 1991, 2, "Der Titel ist eine Redewendung aus den US-Südstaaten für „die Fassung verlieren“.", "Losing My Religion"),
    ("song-zombie", "Zombie", "The Cranberries", 1994, 2, "Der Song ist ein Protest gegen einen IRA-Anschlag in Warrington 1993.", "Zombie (The Cranberries song)"),
    ("song-gangstas-paradise", "Gangsta’s Paradise", "Coolio feat. L.V.", 1995, 1, "Der Song baut auf Stevie Wonders „Pastime Paradise“ auf.", "Gangsta's Paradise"),
    ("song-no-diggity", "No Diggity", "Blackstreet feat. Dr. Dre", 1996, 3, "Neben Blackstreet rappen Dr. Dre und Queen Pen.", "No Diggity"),
    ("song-torn", "Torn", "Natalie Imbruglia", 1997, 2, "Eigentlich ein Cover: Das Original stammt von der Band Ednaswap.", "Torn (Ednaswap song)"),
    ("song-freed-from-desire", "Freed from Desire", "Gala", 1996, 2, "Gala ist eine italienische Sängerin.", "Freed from Desire"),
    ("song-bitter-sweet-symphony", "Bitter Sweet Symphony", "The Verve", 1997, 2, "Die Streicher stammen aus einer Orchesterfassung von „The Last Time“ der Rolling Stones.", "Bitter Sweet Symphony"),
    # 2000er
    ("song-seven-nation-army", "Seven Nation Army", "The White Stripes", 2003, 1, "Das Riff singen Fans in Stadien auf der ganzen Welt.", "Seven Nation Army"),
    ("song-crazy-gnarls", "Crazy", "Gnarls Barkley", 2006, 2, "Gnarls Barkley sind CeeLo Green und Danger Mouse.", "Crazy (Gnarls Barkley song)"),
    ("song-in-da-club", "In da Club", "50 Cent", 2003, 2, "Produziert hat den Song unter anderem Dr. Dre.", "In da Club"),
    ("song-rehab", "Rehab", "Amy Winehouse", 2006, 2, "Der Song erschien auf dem Album „Back to Black“.", "Rehab (Amy Winehouse song)"),
    ("song-viva-la-vida", "Viva la Vida", "Coldplay", 2008, 1, "Der Titel geht auf ein Gemälde von Frida Kahlo zurück.", "Viva la Vida"),
    ("song-junge", "Junge", "Die Ärzte", 2007, 2, "Der Text spielt mit typischen Sätzen besorgter Eltern.", "Junge (song)"),
    ("song-bleeding-love", "Bleeding Love", "Leona Lewis", 2007, 2, "Leona Lewis hatte zuvor die britische Castingshow „The X Factor“ gewonnen.", "Bleeding Love"),
    ("song-chasing-cars", "Chasing Cars", "Snow Patrol", 2006, 3, "Die Band gründete sich im schottischen Dundee.", "Chasing Cars"),
    ("song-hung-up", "Hung Up", "Madonna", 2005, 2, "Der Song sampelt ABBAs „Gimme! Gimme! Gimme!“.", "Hung Up"),
    # 2010er
    ("song-party-rock-anthem", "Party Rock Anthem", "LMFAO", 2011, 2, "LMFAO bestand aus Redfoo und seinem Neffen Sky Blu.", "Party Rock Anthem"),
    ("song-call-me-maybe", "Call Me Maybe", "Carly Rae Jepsen", 2011, 1, "Carly Rae Jepsen stammt aus Kanada.", "Call Me Maybe"),
    ("song-get-lucky", "Get Lucky", "Daft Punk feat. Pharrell Williams", 2013, 1, "Nile Rodgers spielt darauf die Gitarre.", "Get Lucky (Daft Punk song)"),
    ("song-let-it-go", "Let It Go", "Idina Menzel", 2013, 2, "Der Song stammt aus dem Disney-Film „Die Eiskönigin“.", "Let It Go (Disney song)"),
    ("song-hello-adele", "Hello", "Adele", 2015, 1, "Die erste Single aus Adeles Album „25“.", "Hello (Adele song)"),
    ("song-old-town-road", "Old Town Road", "Lil Nas X", 2018, 2, "Ein Remix mit Billy Ray Cyrus machte den Song zum Welthit.", "Old Town Road"),
    ("song-auf-uns", "Auf uns", "Andreas Bourani", 2014, 2, "Der Song wurde zur Hymne der Fußball-WM 2014.", "Auf uns"),
    ("song-choere", "Chöre", "Mark Forster", 2016, 3, "Mark Forster war Coach bei „The Voice Kids“.", "Chöre"),
    ("song-lean-on", "Lean On", "Major Lazer & DJ Snake feat. MØ", 2015, 3, "MØ ist eine dänische Sängerin.", "Lean On (Major Lazer and DJ Snake song)"),
    ("song-thinking-out-loud", "Thinking Out Loud", "Ed Sheeran", 2014, 2, "Der Song erschien auf dem Album „x“.", "Thinking Out Loud"),
    ("song-shallow", "Shallow", "Lady Gaga & Bradley Cooper", 2018, 2, "Der Song stammt aus dem Film „A Star Is Born“.", "Shallow (Lady Gaga and Bradley Cooper song)"),
    ("song-dance-monkey", "Dance Monkey", "Tones and I", 2019, 2, "Tones and I ist eine australische Sängerin, die als Straßenmusikerin begann.", "Dance Monkey"),
    # 2020er
    ("song-levitating", "Levitating", "Dua Lipa", 2020, 2, "Der Song erschien auf dem Album „Future Nostalgia“.", "Levitating (song)"),
    ("song-drivers-license", "drivers license", "Olivia Rodrigo", 2021, 2, "Olivia Rodrigo war vorher als Schauspielerin bei Disney bekannt.", "Drivers License"),
    ("song-bad-habits", "Bad Habits", "Ed Sheeran", 2021, 2, "Die erste Single aus dem Album „=“.", "Bad Habits (Ed Sheeran song)"),
    ("song-anti-hero", "Anti-Hero", "Taylor Swift", 2022, 2, "Der Song stammt aus dem Album „Midnights“.", "Anti-Hero (song)"),
    ("song-vampire", "vampire", "Olivia Rodrigo", 2023, 3, "Der Song stammt aus dem Album „Guts“.", "Vampire (Olivia Rodrigo song)"),
    ("song-espresso", "Espresso", "Sabrina Carpenter", 2024, 2, "Sabrina Carpenter war früher Schauspielerin bei Disney.", "Espresso (Sabrina Carpenter song)"),
    ("song-die-with-a-smile", "Die with a Smile", "Lady Gaga & Bruno Mars", 2024, 2, "Ein Duett von Lady Gaga und Bruno Mars.", "Die with a Smile"),
    ("song-tattoo-loreen", "Tattoo", "Loreen", 2023, 2, "Mit diesem Song gewann Loreen zum zweiten Mal den Eurovision Song Contest.", "Tattoo (Loreen song)"),
    ("song-heat-waves", "Heat Waves", "Glass Animals", 2020, 3, "Glass Animals sind eine Band aus Oxford.", "Heat Waves"),
    ("song-stay-laroi", "Stay", "The Kid Laroi & Justin Bieber", 2021, 2, "Ein Duett von The Kid Laroi und Justin Bieber.", "Stay (The Kid Laroi and Justin Bieber song)"),
    ("song-save-your-tears", "Save Your Tears", "The Weeknd", 2020, 3, "Der Song erschien auf dem Album „After Hours“.", "Save Your Tears"),
    ("song-unholy", "Unholy", "Sam Smith & Kim Petras", 2022, 3, "Kim Petras ist eine deutsche Sängerin.", "Unholy (Sam Smith and Kim Petras song)"),
    ("song-beautiful-things", "Beautiful Things", "Benson Boone", 2024, 3, "Benson Boone stammt aus dem US-Bundesstaat Washington.", "Beautiful Things (song)"),
    ("song-komet", "Komet", "Udo Lindenberg & Apache 207", 2023, 2, "Ein Duett von Udo Lindenberg und Apache 207.", "Komet (song)"),
    ("song-roller", "Roller", "Apache 207", 2020, 3, "Apache 207 stammt aus Ludwigshafen.", "Roller (song)"),
    ("song-calm-down", "Calm Down", "Rema", 2022, 3, "Rema stammt aus Nigeria; ein Remix mit Selena Gomez machte den Song weltweit bekannt.", "Calm Down (Rema song)"),
    ("song-paint-the-town-red", "Paint the Town Red", "Doja Cat", 2023, 3, "Der Song sampelt „Walk On By“ von Dionne Warwick.", "Paint the Town Red (Doja Cat song)"),
    ("song-houdini", "Houdini", "Dua Lipa", 2023, 3, "Dua Lipas Eltern stammen aus dem Kosovo.", "Houdini (Dua Lipa song)"),
    # Nachschub (Welle 3, zweite Runde)
    ("song-only-you", "Only You (And You Alone)", "The Platters", 1955, 3, "Die Platters waren eine US-amerikanische Gesangsgruppe.", "Only You (And You Alone)"),
    ("song-be-bop-a-lula", "Be-Bop-A-Lula", "Gene Vincent", 1956, 3, "Gene Vincent nahm den Song mit seiner Band The Blue Caps auf.", "Be-Bop-A-Lula"),
    ("song-thatll-be-the-day", "That’ll Be the Day", "Buddy Holly", 1957, 3, "Der Titel geht auf einen Satz von John Wayne im Western „Der schwarze Falke“ zurück.", "That'll Be the Day"),
    ("song-help", "Help!", "The Beatles", 1965, 1, "Titelsong des gleichnamigen Beatles-Films.", "Help! (song)"),
    ("song-california-dreamin", "California Dreamin’", "The Mamas & the Papas", 1965, 2, "Geschrieben von John und Michelle Phillips.", "California Dreamin'"),
    ("song-light-my-fire", "Light My Fire", "The Doors", 1967, 2, "Die Albumversion dauert gut sieben Minuten.", "Light My Fire"),
    ("song-wish-you-were-here", "Wish You Were Here", "Pink Floyd", 1975, 2, "Titelsong des Albums, das an Gründungsmitglied Syd Barrett erinnert.", "Wish You Were Here (Pink Floyd song)"),
    ("song-lady-marmalade", "Lady Marmalade", "Labelle", 1974, 3, "Für den Film „Moulin Rouge!“ wurde der Song 2001 neu aufgenommen.", "Lady Marmalade"),
    ("song-senorita", "Señorita", "Shawn Mendes & Camila Cabello", 2019, 2, "Ein Duett von Shawn Mendes und Camila Cabello.", "Señorita (Shawn Mendes and Camila Cabello song)"),
    ("song-shivers", "Shivers", "Ed Sheeran", 2021, 3, "Der Song erschien auf dem Album „=“.", "Shivers (Ed Sheeran song)"),
    ("song-easy-on-me", "Easy on Me", "Adele", 2021, 2, "Die erste Single aus Adeles Album „30“.", "Easy on Me"),
    ("song-lose-control", "Lose Control", "Teddy Swims", 2023, 3, "Teddy Swims stammt aus dem US-Bundesstaat Georgia.", "Lose Control (Teddy Swims song)"),
    ("song-good-4-u", "good 4 u", "Olivia Rodrigo", 2021, 3, "Der Song stammt aus dem Album „Sour“.", "Good 4 U"),
    ("song-abcdefu", "abcdefu", "GAYLE", 2021, 3, "GAYLE ist eine US-Sängerin aus Texas.", "Abcdefu"),
]

# (id, Prompt, Ortsname (DE), Land, lat, lon, Schwierigkeit 1-5, Fakt, Jahr, Ereignis-Wiki [en], Orts-Wiki [en])
EVENTS = [
    ("e-mondlandung-houston", "1969 meldete Apollo 11 an diese Stadt: „The Eagle has landed.“", "Houston", "USA", 29.760, -95.370, 3, "Das Kontrollzentrum der NASA steht im Johnson Space Center bei Houston.", 1969, "Apollo 11", "Houston"),
    ("e-kaiserkroenung-karl", "Im Jahr 800 wurde Karl der Große hier zum Kaiser gekrönt.", "Rom", "Italien", 41.902, 12.454, 3, "Papst Leo III. krönte ihn am Weihnachtstag im Petersdom.", 800, "Coronation of Charlemagne", "St. Peter's Basilica"),
    ("e-magna-carta", "1215 musste König Johann hier die Magna Carta besiegeln.", "Runnymede", "England", 51.444, -0.565, 5, "Die Wiese liegt an der Themse westlich von London.", 1215, "Magna Carta", "Runnymede"),
    ("e-hastings", "1066 eroberte Wilhelm der Eroberer hier England.", "Hastings (Battle)", "England", 50.912, 0.487, 4, "Die Schlacht wird auf dem Teppich von Bayeux erzählt.", 1066, "Battle of Hastings", "Battle, East Sussex"),
    ("e-konstantinopel-1453", "1453 eroberten die Osmanen diese Stadt.", "Istanbul", "Türkei", 41.008, 28.978, 2, "Damit endete das Byzantinische Reich.", 1453, "Fall of Constantinople", "Istanbul"),
    ("e-westfaelischer-friede", "1648 wurde hier der Friede geschlossen, der den Dreißigjährigen Krieg beendete.", "Münster", "Deutschland", 51.962, 7.626, 4, "Verhandelt wurde parallel in Münster und Osnabrück.", 1648, "Peace of Westphalia", "Münster"),
    ("e-unabhaengigkeit-usa", "1776 wurde hier die Unabhängigkeitserklärung der USA verabschiedet.", "Philadelphia", "USA", 39.949, -75.150, 3, "Unterzeichnet wurde in der Independence Hall.", 1776, "United States Declaration of Independence", "Independence Hall"),
    ("e-boston-tea-party", "1773 kippten Kolonisten hier Tee ins Hafenbecken.", "Boston", "USA", 42.360, -71.058, 3, "Der Protest richtete sich gegen britische Steuern.", 1773, "Boston Tea Party", "Boston"),
    ("e-trafalgar", "1805 siegte Admiral Nelson hier vor der spanischen Küste – und fiel.", "Kap Trafalgar", "Spanien", 36.183, -6.033, 5, "Nelson starb an Bord der HMS Victory.", 1805, "Battle of Trafalgar", "Cape Trafalgar"),
    ("e-austerlitz", "1805 gewann Napoleon hier die „Dreikaiserschlacht“.", "Slavkov u Brna (Austerlitz)", "Tschechien", 49.153, 16.876, 5, "Gegner waren Österreich und Russland.", 1805, "Battle of Austerlitz", "Slavkov u Brna"),
    ("e-voelkerschlacht", "1813 verlor Napoleon hier die Völkerschlacht.", "Leipzig", "Deutschland", 51.340, 12.375, 3, "An die Schlacht erinnert das Völkerschlachtdenkmal.", 1813, "Battle of Leipzig", "Leipzig"),
    ("e-hambacher-fest", "1832 zogen hier Tausende für Freiheit und Einheit auf ein Schloss.", "Hambach (Neustadt an der Weinstraße)", "Deutschland", 49.326, 8.130, 5, "Dort wehte die schwarz-rot-goldene Fahne.", 1832, "Hambach Festival", "Hambach Castle"),
    ("e-paulskirche", "1848 tagte hier das erste gesamtdeutsche Parlament.", "Frankfurt am Main", "Deutschland", 50.111, 8.681, 3, "Die Nationalversammlung tagte in der Paulskirche.", 1848, "Frankfurt Parliament", "St. Paul's Church, Frankfurt"),
    ("e-reichsgruendung", "1871 wurde in einem Spiegelsaal das Deutsche Kaiserreich ausgerufen.", "Versailles", "Frankreich", 48.805, 2.120, 3, "Wilhelm I. wurde dort zum Deutschen Kaiser proklamiert.", 1871, "Proclamation of the German Empire", "Palace of Versailles"),
    ("e-goldrausch-kalifornien", "1848 fand man hier Gold – der kalifornische Goldrausch begann.", "Coloma (Sutter’s Mill)", "USA", 38.800, -120.890, 5, "Der Fund gelang James Marshall an einer Sägemühle.", 1848, "California gold rush", "Coloma, California"),
    ("e-erdbeben-san-francisco", "1906 zerstörten hier ein Erdbeben und Brände weite Teile der Stadt.", "San Francisco", "USA", 37.775, -122.419, 3, "Die Brände wüteten mehrere Tage lang.", 1906, "1906 San Francisco earthquake", "San Francisco"),
    ("e-erdbeben-lissabon", "1755 zerstörten hier Erdbeben, Tsunami und Feuer eine Hauptstadt.", "Lissabon", "Portugal", 38.722, -9.139, 3, "Das Beben erschütterte das Denken der Aufklärung.", 1755, "1755 Lisbon earthquake", "Lisbon"),
    ("e-titanic-start", "1912 legte die Titanic hier zu ihrer einzigen Fahrt ab.", "Southampton", "England", 50.909, -1.404, 4, "Ihr Ziel war New York.", 1912, "Titanic", "Southampton"),
    ("e-hindenburg", "1937 ging hier das Luftschiff „Hindenburg“ in Flammen auf.", "Lakehurst", "USA", 40.033, -74.353, 4, "Danach endete die Ära der großen Passagier-Luftschiffe.", 1937, "Hindenburg disaster", "Naval Air Engineering Station Lakehurst"),
    ("e-stalingrad", "1943 kapitulierte hier die 6. Armee der Wehrmacht.", "Wolgograd (Stalingrad)", "Russland", 48.708, 44.513, 3, "Die Schlacht gilt als Wendepunkt des Zweiten Weltkriegs.", 1943, "Battle of Stalingrad", "Volgograd"),
    ("e-nagasaki", "Am 9. August 1945 fiel hier die zweite Atombombe.", "Nagasaki", "Japan", 32.750, 129.878, 3, "Wenige Tage später kapitulierte Japan.", 1945, "Atomic bombings of Hiroshima and Nagasaki", "Nagasaki"),
    ("e-potsdamer-konferenz", "1945 beschlossen die Siegermächte hier über Deutschlands Zukunft.", "Potsdam", "Deutschland", 52.391, 13.064, 3, "Getagt wurde im Schloss Cecilienhof.", 1945, "Potsdam Conference", "Cecilienhof"),
    ("e-nuernberger-prozesse", "Ab 1945 wurden hier die Hauptkriegsverbrecher angeklagt.", "Nürnberg", "Deutschland", 49.454, 11.077, 2, "Verhandelt wurde im Saal 600 des Justizpalasts.", 1945, "Nuremberg trials", "Palace of Justice (Nuremberg)"),
    ("e-uno-gruendung", "1945 unterzeichneten 50 Staaten hier die Charta der Vereinten Nationen.", "San Francisco", "USA", 37.779, -122.419, 4, "Der Sitz der UNO kam später nach New York.", 1945, "Charter of the United Nations", "San Francisco"),
    ("e-luftbruecke", "1948 landeten hier im Minutentakt „Rosinenbomber“.", "Berlin-Tempelhof", "Deutschland", 52.473, 13.402, 3, "Die Luftbrücke versorgte West-Berlin während der Blockade.", 1948, "Berlin Blockade", "Berlin Tempelhof Airport"),
    ("e-grundgesetz", "1949 trat hier der Parlamentarische Rat zusammen, um das Grundgesetz zu beschließen.", "Bonn", "Deutschland", 50.737, 7.098, 3, "Bonn wurde danach provisorische Hauptstadt.", 1949, "Basic Law for the Federal Republic of Germany", "Bonn"),
    ("e-roemische-vertraege", "1957 wurde hier die Europäische Wirtschaftsgemeinschaft gegründet.", "Rom", "Italien", 41.893, 12.483, 4, "Unterzeichnet wurde im Kapitol.", 1957, "Treaty of Rome", "Rome"),
    ("e-mauerbau", "Im August 1961 begann man hier, eine Mauer quer durch die Stadt zu bauen.", "Berlin", "Deutschland", 52.520, 13.405, 1, "Die Mauer stand gut 28 Jahre.", 1961, "Berlin Wall", "Berlin"),
    ("e-kennedy-berliner", "1963 sagte John F. Kennedy hier: „Ich bin ein Berliner.“", "Berlin-Schöneberg", "Deutschland", 52.485, 13.344, 2, "Die Rede hielt er vor dem Rathaus Schöneberg.", 1963, "Ich bin ein Berliner", "Rathaus Schöneberg"),
    ("e-i-have-a-dream", "1963 hielt Martin Luther King hier seine Rede „I Have a Dream“.", "Washington, D. C.", "USA", 38.889, -77.050, 2, "Er sprach auf den Stufen des Lincoln Memorial.", 1963, "I Have a Dream", "Lincoln Memorial"),
    ("e-prager-fruehling", "1968 beendeten Panzer des Warschauer Pakts hier einen Reformversuch.", "Prag", "Tschechien", 50.076, 14.438, 3, "Der Reformkurs hieß „Sozialismus mit menschlichem Antlitz“.", 1968, "Prague Spring", "Prague"),
    ("e-olympia-muenchen", "1972 überschattete ein Anschlag die Olympischen Spiele in dieser Stadt.", "München", "Deutschland", 48.137, 11.576, 2, "Elf Mitglieder des israelischen Olympia-Teams wurden getötet.", 1972, "Munich massacre", "Munich"),
    ("e-nelkenrevolution", "1974 stürzte hier eine fast unblutige Revolution eine Diktatur.", "Lissabon", "Portugal", 38.722, -9.139, 4, "Soldaten steckten sich Nelken in die Gewehrläufe.", 1974, "Carnation Revolution", "Lisbon"),
    ("e-danzig-solidarnosc", "1980 gründete sich auf einer Werft hier die Gewerkschaft Solidarność.", "Danzig (Gdańsk)", "Polen", 54.360, 18.649, 4, "Ihr Anführer war Lech Wałęsa.", 1980, "Solidarity (Polish trade union)", "Gdańsk Shipyard"),
    ("e-challenger", "1986 zerbrach kurz nach dem Start von hier die Raumfähre Challenger.", "Cape Canaveral", "USA", 28.608, -80.604, 4, "Alle sieben Astronauten kamen ums Leben.", 1986, "Space Shuttle Challenger disaster", "Kennedy Space Center Launch Complex 39"),
    ("e-montagsdemos", "1989 riefen hier Zehntausende bei Montagsdemonstrationen „Wir sind das Volk“.", "Leipzig", "Deutschland", 51.339, 12.379, 3, "Am 9. Oktober 1989 blieb die befürchtete Gewalt aus.", 1989, "Monday demonstrations in East Germany", "St. Nicholas Church, Leipzig"),
    ("e-maastricht", "1992 wurde hier der Vertrag über die Europäische Union unterzeichnet.", "Maastricht", "Niederlande", 50.851, 5.691, 3, "Der Vertrag legte den Grundstein für den Euro.", 1992, "Maastricht Treaty", "Maastricht"),
    ("e-dolly", "1996 kam hier mit dem Schaf Dolly das erste geklonte Säugetier zur Welt.", "Roslin (bei Edinburgh)", "Schottland", 55.856, -3.163, 5, "Dolly wurde aus einer Euterzelle geklont.", 1996, "Dolly (sheep)", "Roslin Institute"),
    ("e-tsunami-2004", "Ein Seebeben vor dieser Insel löste 2004 einen verheerenden Tsunami aus.", "Sumatra", "Indonesien", 3.316, 95.854, 4, "Die Wellen trafen Küsten rund um den Indischen Ozean.", 2004, "2004 Indian Ocean earthquake and tsunami", "Sumatra"),
    ("e-fukushima", "2011 kam es hier nach einem Tsunami zu einer Kernschmelze.", "Fukushima Daiichi", "Japan", 37.421, 141.033, 3, "Deutschland beschloss danach den Atomausstieg.", 2011, "Fukushima nuclear accident", "Fukushima Daiichi Nuclear Power Plant"),
    ("e-wm-2014-finale", "2014 wurde Deutschland hier mit einem 1:0 gegen Argentinien Weltmeister.", "Rio de Janeiro", "Brasilien", -22.912, -43.230, 2, "Das Siegtor schoss Mario Götze in der Verlängerung.", 2014, "2014 FIFA World Cup final", "Maracanã Stadium"),
    ("e-notre-dame-brand", "2019 brannte hier der Dachstuhl einer berühmten Kathedrale.", "Paris", "Frankreich", 48.853, 2.350, 2, "Der Spitzturm stürzte ein; 2024 wurde die Kathedrale wiedereröffnet.", 2019, "Notre-Dame de Paris fire", "Notre-Dame de Paris"),
    ("e-pest-messina", "1347 brachten Schiffe die Pest in diesen sizilianischen Hafen – der Schwarze Tod erreichte Europa.", "Messina", "Italien", 38.193, 15.554, 5, "In wenigen Jahren starb ein großer Teil der Bevölkerung Europas.", 1347, "Black Death", "Messina"),
    ("e-jeanne-darc", "1431 wurde Jeanne d’Arc hier auf dem Scheiterhaufen verbrannt.", "Rouen", "Frankreich", 49.443, 1.099, 4, "1920 wurde sie heiliggesprochen.", 1431, "Joan of Arc", "Rouen"),
    ("e-worms-reichstag", "1521 weigerte sich Luther hier vor dem Kaiser, zu widerrufen.", "Worms", "Deutschland", 49.632, 8.359, 4, "Danach wurde die Reichsacht über ihn verhängt.", 1521, "Diet of Worms", "Worms, Germany"),
    ("e-armada", "1588 brach von diesem Hafen die Spanische Armada gegen England auf – sie scheiterte.", "Lissabon", "Portugal", 38.722, -9.139, 5, "Stürme vernichteten viele Schiffe auf dem Rückweg.", 1588, "Spanish Armada", "Lisbon"),
    ("e-mayflower", "1620 landeten die Pilgerväter mit der Mayflower hier.", "Plymouth (Massachusetts)", "USA", 41.958, -70.667, 4, "Die Siedlung heißt bis heute Plymouth.", 1620, "Mayflower", "Plymouth, Massachusetts"),
    ("e-brand-london", "1666 zerstörte ein Großbrand diese Stadt fast vollständig.", "London", "England", 51.513, -0.089, 2, "Das Feuer brach in einer Bäckerei in der Pudding Lane aus.", 1666, "Great Fire of London", "London"),
    ("e-wien-belagerung", "1683 scheiterte die Belagerung dieser Stadt durch ein osmanisches Heer.", "Wien", "Österreich", 48.208, 16.373, 3, "Ein Entsatzheer unter Jan III. Sobieski siegte am Kahlenberg.", 1683, "Battle of Vienna", "Vienna"),
    ("e-erste-eisenbahn-de", "1835 fuhr hier die erste deutsche Eisenbahn los.", "Nürnberg", "Deutschland", 49.452, 11.077, 3, "Die Ludwigseisenbahn fuhr nach Fürth.", 1835, "Bavarian Ludwig Railway", "Nuremberg"),
    ("e-benz-patent", "1886 fuhr Carl Benz hier erstmals öffentlich mit seinem Patent-Motorwagen.", "Mannheim", "Deutschland", 49.487, 8.466, 4, "Der Benz Patent-Motorwagen hatte drei Räder.", 1886, "Benz Patent-Motorwagen", "Mannheim"),
    ("e-eiffelturm", "1889 wurde hier zur Weltausstellung ein eiserner Turm eröffnet.", "Paris", "Frankreich", 48.858, 2.294, 1, "Er war damals das höchste Bauwerk der Welt.", 1889, "Eiffel Tower", "Eiffel Tower"),
    ("e-olympia-1896", "1896 fanden hier die ersten Olympischen Spiele der Neuzeit statt.", "Athen", "Griechenland", 37.968, 23.741, 2, "Das Panathinaiko-Stadion ist ganz aus Marmor.", 1896, "1896 Summer Olympics", "Panathenaic Stadium"),
    ("e-amundsen-suedpol", "1911 erreichte Roald Amundsen als Erster diesen Punkt.", "Südpol", "Antarktis", -90.000, 0.000, 3, "Robert Scott kam rund einen Monat später an.", 1911, "Amundsen's South Pole expedition", "South Pole"),
    ("e-russische-revolution", "1917 stürmten Bolschewiki hier den Winterpalast.", "Sankt Petersburg", "Russland", 59.940, 30.314, 3, "Die Stadt hieß damals Petrograd.", 1917, "October Revolution", "Winter Palace"),
    ("e-weimarer-republik", "1919 tagte in dieser Stadt die Nationalversammlung und gab der Republik ihren Namen.", "Weimar", "Deutschland", 50.979, 11.329, 3, "Getagt wurde im Deutschen Nationaltheater.", 1919, "Weimar National Assembly", "Weimar"),
    ("e-penicillin", "1928 entdeckte Alexander Fleming in dieser Stadt das Penicillin.", "London", "England", 51.517, -0.174, 4, "Er arbeitete im St Mary’s Hospital.", 1928, "Penicillin", "St Mary's Hospital, London"),
    ("e-wm-1990-finale", "1990 gewann die deutsche Nationalelf das WM-Finale in dieser Stadt.", "Rom", "Italien", 41.934, 12.455, 3, "Andreas Brehme verwandelte den entscheidenden Elfmeter.", 1990, "1990 FIFA World Cup final", "Stadio Olimpico"),
    ("e-ezb-start", "1998 nahm in dieser Stadt die Europäische Zentralbank ihre Arbeit auf.", "Frankfurt am Main", "Deutschland", 50.110, 8.703, 3, "2002 kam das Euro-Bargeld.", 1998, "European Central Bank", "Frankfurt"),
    ("e-wm-2006", "2006 begann die „Sommermärchen“-WM mit dem Eröffnungsspiel in dieser Stadt.", "München", "Deutschland", 48.219, 11.625, 3, "Deutschland gewann das Spiel 4:2 gegen Costa Rica.", 2006, "2006 FIFA World Cup", "Allianz Arena"),
    # Nachschub (zweite Runde)
    ("e-olympia-1936", "1936 gewann Jesse Owens hier bei Olympischen Spielen vier Goldmedaillen.", "Berlin (Olympiastadion)", "Deutschland", 52.515, 13.239, 3, "Die Spiele sollten der NS-Propaganda dienen.", 1936, "1936 Summer Olympics", "Olympiastadion (Berlin)"),
    ("e-abba-brighton", "1974 gewann ABBA hier mit „Waterloo“ den Eurovision Song Contest.", "Brighton", "England", 50.823, -0.138, 4, "Es war der erste Sieg für Schweden.", 1974, "Eurovision Song Contest 1974", "Brighton Dome"),
    ("e-caesar", "44 v. Chr. wurde Julius Cäsar in dieser Stadt ermordet.", "Rom", "Italien", 41.895, 12.477, 3, "Es geschah an den Iden des März.", -44, "Assassination of Julius Caesar", "Theatre of Pompey"),
    ("e-tordesillas", "1494 teilten Spanien und Portugal hier die Neue Welt unter sich auf.", "Tordesillas", "Spanien", 41.502, -5.000, 5, "Deshalb spricht man in Brasilien heute Portugiesisch.", 1494, "Treaty of Tordesillas", "Tordesillas"),
    ("e-edikt-nantes", "1598 gewährte König Heinrich IV. hier den Hugenotten Religionsfreiheit.", "Nantes", "Frankreich", 47.218, -1.554, 5, "Ludwig XIV. hob das Edikt 1685 wieder auf.", 1598, "Edict of Nantes", "Nantes"),
    ("e-augsburger-religionsfriede", "1555 wurde hier ein Religionsfrieden geschlossen: Der Landesherr bestimmt die Konfession.", "Augsburg", "Deutschland", 48.371, 10.898, 4, "Die Formel dafür lautet „Cuius regio, eius religio“.", 1555, "Peace of Augsburg", "Augsburg"),
    ("e-bhopal", "1984 trat hier giftiges Gas aus einer Pestizidfabrik aus.", "Bhopal", "Indien", 23.259, 77.413, 4, "Es gilt als eine der schwersten Industriekatastrophen.", 1984, "Bhopal disaster", "Bhopal"),
    ("e-nine-eleven", "Am 11. September 2001 stürzten hier zwei Hochhaustürme nach Terroranschlägen ein.", "New York", "USA", 40.712, -74.013, 1, "Heute steht dort das One World Trade Center.", 2001, "September 11 attacks", "World Trade Center (1973–2001)"),
    ("e-saigon", "1975 endete mit der Einnahme dieser Stadt der Vietnamkrieg.", "Ho-Chi-Minh-Stadt (Saigon)", "Vietnam", 10.776, 106.700, 4, "Die Stadt wurde danach umbenannt.", 1975, "Fall of Saigon", "Ho Chi Minh City"),
    ("e-schweinebucht", "1961 scheiterte hier eine von der CIA unterstützte Invasion Kubas.", "Schweinebucht", "Kuba", 22.083, -81.167, 4, "Die Niederlage stärkte Fidel Castro.", 1961, "Bay of Pigs Invasion", "Bay of Pigs"),
    ("e-jerusalem-1099", "1099 eroberten Kreuzfahrer diese Stadt.", "Jerusalem", "Israel/Palästina", 31.778, 35.235, 4, "Es war das Ziel des Ersten Kreuzzugs.", 1099, "Siege of Jerusalem (1099)", "Jerusalem"),
    ("e-rom-410", "410 plünderten die Westgoten unter Alarich diese Stadt.", "Rom", "Italien", 41.893, 12.483, 5, "Zum ersten Mal seit 800 Jahren fiel Rom an fremde Truppen.", 410, "Sack of Rome (410)", "Rome"),
    ("e-thermopylen", "480 v. Chr. hielten Spartaner unter König Leonidas hier ein persisches Heer auf.", "Thermopylen", "Griechenland", 38.796, 22.536, 4, "Der Name bedeutet „warme Tore“ – nach heißen Quellen.", -480, "Battle of Thermopylae", "Thermopylae"),
    ("e-napoleon-kroenung", "1804 setzte sich Napoleon hier selbst die Kaiserkrone auf.", "Paris", "Frankreich", 48.853, 2.350, 3, "Der Papst war dabei, krönte ihn aber nicht.", 1804, "Coronation of Napoleon", "Notre-Dame de Paris"),
    ("e-terrakotta", "1974 stießen Bauern hier beim Brunnenbau auf die Terrakotta-Armee.", "Xi’an", "China", 34.385, 109.273, 4, "Tausende lebensgroße Tonkrieger bewachen das Grab des ersten Kaisers.", 1974, "Terracotta Army", "Mausoleum of the First Qin Emperor"),
    ("e-rosetta", "1799 fanden französische Soldaten hier einen Stein, der half, Hieroglyphen zu entziffern.", "Rosette (Raschid)", "Ägypten", 31.404, 30.417, 5, "Der Stein steht heute im British Museum.", 1799, "Rosetta Stone", "Rosetta"),
    ("e-lascaux", "1940 entdeckten Jugendliche hier eine Höhle mit steinzeitlichen Malereien.", "Lascaux (Montignac)", "Frankreich", 45.054, 1.169, 4, "Die Originalhöhle ist für Besucher gesperrt.", 1940, "Lascaux", "Lascaux"),
    ("e-oetzi", "1991 fanden Wanderer hier im Gletschereis eine über 5000 Jahre alte Mumie.", "Ötztaler Alpen", "Italien/Österreich", 46.779, 10.840, 3, "Die Mumie liegt heute in Bozen.", 1991, "Ötzi", "Ötztal Alps"),
]


CACHE = ROOT / ".audit-work/content-welle3-cache.json"
_cache: dict[str, dict] = json.loads(CACHE.read_text(encoding="utf-8")) if CACHE.exists() else {}


def get(url: str) -> dict:
    """GET mit Datei-Cache und höflicher Drossel (Wikimedia-API-Etikette)."""
    if url in _cache:
        return _cache[url]
    for attempt in range(5):
        try:
            time.sleep(0.4)
            data = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30).read())
            _cache[url] = data
            CACHE.parent.mkdir(parents=True, exist_ok=True)
            CACHE.write_text(json.dumps(_cache), encoding="utf-8")
            return data
        except Exception:  # noqa: BLE001 - Netz/Rate-Limit: warten, erneut
            time.sleep(5 * 2 ** attempt)
    raise RuntimeError(f"nicht erreichbar: {url}")


def wiki_item(title: str, lang: str = "en") -> tuple[str, str] | None:
    """Wikipedia-Titel → (QID, kanonische URL). Folgt Weiterleitungen."""
    q = urllib.parse.urlencode({"action": "query", "titles": title, "prop": "pageprops|info", "inprop": "url",
                                "redirects": "1", "format": "json"})
    pages = get(f"https://{lang}.wikipedia.org/w/api.php?{q}").get("query", {}).get("pages", {})
    for p in pages.values():
        qid = p.get("pageprops", {}).get("wikibase_item")
        if qid and "missing" not in p:
            return qid, p["fullurl"]
    return None


_entities: dict[str, dict] = {}


def entity(qid: str) -> dict:
    if qid not in _entities:
        data = get(f"https://www.wikidata.org/wiki/Special:EntityData/{qid}.json")
        _entities[qid] = next(iter(data["entities"].values()))
    return _entities[qid]


def claim_years(e: dict, props: list[str]) -> list[int]:
    years = []
    for prop in props:
        for c in e.get("claims", {}).get(prop, []):
            v = c.get("mainsnak", {}).get("datavalue", {}).get("value")
            if isinstance(v, dict) and "time" in v:
                m = re.match(r"([+-])(\d+)-", v["time"])
                if m:
                    y = int(m.group(2)) * (-1 if m.group(1) == "-" else 1)
                    years.append(y)
    return years


def label(qid: str) -> str:
    e = entity(qid)
    labels = e.get("labels", {})
    # Wikidata führt viele Namen nur noch als sprachübergreifendes „mul"-Label.
    return (labels.get("en") or labels.get("mul") or labels.get("de") or {}).get("value", "")


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def performers(e: dict) -> list[str]:
    out = []
    for c in e.get("claims", {}).get("P175", []):
        v = c.get("mainsnak", {}).get("datavalue", {}).get("value")
        if isinstance(v, dict) and v.get("id"):
            out.append(label(v["id"]))
    return out


def artist_ok(ours: str, theirs: list[str]) -> bool:
    main = norm(re.split(r"\s+(?:feat\.|&|and)\s+", ours)[0]).replace("the ", "")
    return any(main in norm(t).replace("the ", "") or norm(t).replace("the ", "") in main for t in theirs if t)


def km(a: tuple[float, float], b: tuple[float, float]) -> float:
    la1, lo1, la2, lo2 = map(math.radians, (*a, *b))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(h))


def coords(e: dict) -> tuple[float, float] | None:
    for c in e.get("claims", {}).get("P625", []):
        v = c.get("mainsnak", {}).get("datavalue", {}).get("value")
        if isinstance(v, dict) and "latitude" in v:
            return v["latitude"], v["longitude"]
    return None


EVENT_KM = 150


def event_near(ev: dict, target: tuple[float, float]) -> float | None:
    """Kleinste Entfernung zwischen Ziel und belegtem Ereignis-Ort; None = nicht belegt."""
    best = None
    own = coords(ev)
    if own:
        best = km(own, target)
    for prop in ("P276", "P131", "P706", "P189", "P840"):
        for c in ev.get("claims", {}).get(prop, []):
            v = c.get("mainsnak", {}).get("datavalue", {}).get("value")
            if isinstance(v, dict) and v.get("id"):
                try:
                    pc = coords(entity(v["id"]))
                except RuntimeError:
                    continue
                if pc:
                    d = km(pc, target)
                    best = d if best is None else min(best, d)
    return best


def verify_songs(existing_ids: set[str], existing_keys: set[str]) -> tuple[list[dict], list[str]]:
    ok, dropped = [], []
    for sid, title, artist, year, diff, fact, wtitle in SONGS:
        key = norm(title) + "|" + norm(artist)
        if sid in existing_ids or key in existing_keys:
            dropped.append(f"{sid}: schon im Katalog")
            continue
        try:
            hit = wiki_item(wtitle)
        except RuntimeError as err:
            dropped.append(f"{sid}: {err}")
            continue
        if not hit:
            dropped.append(f"{sid}: kein Wikipedia-Artikel „{wtitle}“")
            continue
        qid, url = hit
        try:
            e = entity(qid)
            perf = performers(e)
        except RuntimeError as err:
            dropped.append(f"{sid}: {err}")
            continue
        if not artist_ok(artist, perf):
            dropped.append(f"{sid}: Interpret passt nicht ({artist} vs {perf})")
            continue
        years = claim_years(e, ["P577"])
        if not years:
            dropped.append(f"{sid}: kein Veröffentlichungsdatum in Wikidata")
            continue
        first = min(years)
        if first != year:
            dropped.append(f"{sid}: Jahr {year} ≠ Wikidata {first}")
            continue
        ok.append({"id": sid, "title": title, "artist": artist, "year": year, "difficulty": diff, "fact": fact,
                   "source": url, "aiGenerated": True})
        print(f"✓ {sid} {year} {url}", flush=True)
    return ok, dropped


def verify_events(existing_ids: set[str]) -> tuple[list[dict], list[str]]:
    ok, dropped = [], []
    for eid, prompt, name, country, lat, lon, diff, fact, year, ewiki, pwiki in EVENTS:
        if eid in existing_ids:
            dropped.append(f"{eid}: schon im Katalog")
            continue
        try:
            ev = wiki_item(ewiki)
            pl = wiki_item(pwiki)
            if ev:
                entity(ev[0])
            if pl:
                entity(pl[0])
        except RuntimeError as err:
            dropped.append(f"{eid}: {err}")
            continue
        if not ev or not pl:
            dropped.append(f"{eid}: Artikel fehlt ({ewiki if not ev else pwiki})")
            continue
        years = claim_years(entity(ev[0]), ["P585", "P580", "P571", "P577", "P793", "P575"])
        # Nur echte Ereignis-Jahre zählen; für Personen/Objekte (Jeanne d’Arc, Eiffelturm …)
        # prüfen wir zusätzlich das Datum am Ort (P571 Gründung/Eröffnung) bzw. Todesjahr (P570).
        years += claim_years(entity(ev[0]), ["P570", "P1619"])
        if year not in years:
            dropped.append(f"{eid}: Jahr {year} nicht in Wikidata {sorted(set(years))[:8]}")
            continue
        c = coords(entity(pl[0])) or coords(entity(ev[0]))
        if not c:
            dropped.append(f"{eid}: keine Koordinaten für {pwiki}")
            continue
        dist = km((lat, lon), c)
        if dist > MAX_KM:
            dropped.append(f"{eid}: Koordinaten {dist:.0f} km entfernt von Wikidata {c}")
            continue
        # Fand das Ereignis wirklich dort statt? Ereignis-Koordinate (P625) oder
        # Ort des Ereignisses (P276/P131/P17 → P625) muss in der Nähe liegen.
        near = event_near(entity(ev[0]), c)
        if near is None:
            dropped.append(f"{eid}: Ort des Ereignisses in Wikidata nicht belegt")
            continue
        if near > EVENT_KM:
            dropped.append(f"{eid}: Ereignis-Ort laut Wikidata {near:.0f} km entfernt")
            continue
        ok.append({"id": eid, "prompt": prompt, "name": name, "country": country,
                   "lat": round(c[0], 3), "lon": round(c[1], 3), "difficulty": diff, "fact": fact,
                   "source": ev[1], "aiGenerated": True})
        print(f"✓ {eid} {year} {dist:.1f} km {ev[1]}", flush=True)
    return ok, dropped


def main() -> None:
    songs_path, events_path = DATA / "songs.json", DATA / "geoEvents.json"
    songs = json.loads(songs_path.read_text(encoding="utf-8"))
    events = json.loads(events_path.read_text(encoding="utf-8"))
    new_songs, drop_s = verify_songs({s["id"] for s in songs}, {norm(s["title"]) + "|" + norm(s["artist"]) for s in songs})
    new_events, drop_e = verify_events({e["id"] for e in events})
    report = {"songs_added": len(new_songs), "songs_dropped": drop_s, "events_added": len(new_events), "events_dropped": drop_e}
    out = ROOT / ".audit-work/content-welle3.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=1))
    if "--write" in sys.argv:
        songs_path.write_text(json.dumps(songs + new_songs, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        events_path.write_text(json.dumps(events + new_events, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print(f"geschrieben: {len(songs) + len(new_songs)} Songs, {len(events) + len(new_events)} Ereignisse")


if __name__ == "__main__":
    main()
