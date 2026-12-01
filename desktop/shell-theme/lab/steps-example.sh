gs panel-invert-tray-icons true; gs panel-transparency true; gs panel-transparency-level 0; gs panel-blur false
shot5() { for w in dark middark mid light mixed; do wall $w; snap "$1-$w"; done; }
theme 'Desk-islands'; shot5 fin-islands
wall mid; note "Dinner with Phil" "7:30 PM at Lilia. Leave by 6:55 to be on time."; snap fin-banner-mid; sleep 1
open quick; snap fin-quick; open date; snap fin-date; open overview; sleep 1; snap fin-overview; open desktop
theme 'Desk-frost'; shot5 fin-frost
gs panel-blur true; sleep 2; shot5 fin-frostblur; gs panel-blur false
theme ''; gs panel-transparency false; shot5 fin-stock
wall mid; note "Dinner with Phil" "7:30 PM at Lilia. Leave by 6:55 to be on time."; snap fin-stockbanner-mid
