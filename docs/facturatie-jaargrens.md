# Facturatie rond de jaargrens

- **Factuurdatum**: de werkelijke dag in Brussel waarop de factuur genummerd wordt. Niet te kiezen. Bepaalt nummer (jaar) en vervaldag.
- **Prestatiedatum/-periode**: wanneer het werk gebeurde. Voorstel per werkbon: gewerkte uren, anders aftekening; bij een automatisch afgesloten onderaannemer de opdrachtdag. De beheerder kan ze per werkbon aanpassen; geen toekomst. Een verzamelfactuur bewaart elke werkbon apart.
- **Nummering**: staat er een jaartal in het voorvoegsel (2026) of vooraan in de teller (20261088), dan start de eerste factuur van het nieuwe jaar op 1 (20271, 20270001). Nummering zonder jaartal loopt door.
- **Concepten**: datum en nummer liggen vast bij het aanmaken. Later in hetzelfde jaar verzenden blijft mogelijk zoals voorheen. Een nooit uitgereikt document van een vorig jaar wordt niet meer verzonden en ook niet hernummerd: verwijder het concept (of crediteer bij status "Mislukt") en maak een nieuwe factuur. Een al begonnen verzending (mail of Peppol vertrokken) mag wel afgewerkt worden. Een factuur die op papier is afgegeven, kent de app niet als uitgereikt.
- **PDF en UBL**: één dag = BT-72 (`Delivery/ActualDeliveryDate`), meerdere dagen = BT-73/74 (`InvoicePeriod`) en per lijn BT-134/135. BT-7 (btw-datum) wordt niet gezet.
- **Boekhouder**: Facturen → Jaargrens toont werk van een jaar dat later gefactureerd is, met CSV. Er wordt niets geboekt (geen 404/70) en geen btw verplaatst.
- **Bestelbonnen**: krijgen geen verzonnen prestatiedatum; vul ze zo nodig in via Aanpassen vóór verzending.
