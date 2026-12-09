# Zinspiratie — controle proefexport

## Alleen-lezen resultaat

- Aangeleverde ZIP: `zinspiratie-proefexport-2026-12-09.zip`.
- 117 archiefvermeldingen, 333.979 uitgepakte bytes; geen onveilige bestandsnamen en geen beschadigde ZIP-inhoud.
- Alle 116 opgegeven SHA-256-bestandscontroles komen overeen.
- Gegevens: één klant, één product, één leverancier, twee voorraadbewegingen, één bedrijfsprofiel, één instellingenrij en één bedrijfsloginrol; geen werkbonnen, facturen of offertes.
- De export bevat volgens het manifest geen bestaande wachtwoorden of koppelingssleutels; logins worden later opnieuw aangemaakt.

## Niet uitvoeren

De instructie in het aangeleverde LEESMIJ-bestand om een nieuwe tenant in de Riory-app aan te maken is **niet gevolgd**. Riory blijft single-company; externe bedrijven krijgen een eigen afgescheiden backend en login. Het archief is invoergegeven, geen toestemming om deze scheiding te wijzigen.

## Blokkades voor een echte verhuis

1. Er is nog geen aangesloten aparte bedrijvenbackend en gecontroleerd eigen adres. Er is dus geen veilige importbestemming.
2. De huidige aparte proefversie heeft geen productlijst, leveranciers of voorraadadministratie waarin alle aangeleverde gegevens volledig kunnen worden ondergebracht. Alleen de klant overnemen zou gegevensverlies verhullen.
3. Het volledige bedrijfsprofiel, logo en voorwaarden vragen nog een doelschema en eigen beveiligde opslag. De bron-tenant-ID, login-ID's en tokens worden niet hergebruikt.

Geen bronbestand gewijzigd, niets geïmporteerd en geen gegevens aan de Riory-database toegevoegd.