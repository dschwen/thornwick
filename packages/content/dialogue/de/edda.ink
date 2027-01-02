// Edda, Müllerin von Oljaer (deutsch). Dieselben Knoten wie dialogue/en/edda.ink:
// Knoten topic_<schlüsselwort> beantworten Schlüsselwörter; [[id=Wort]] zeigt das Wort.
=== greet ===
{ quest("q_wheel") == 0 and flag("met_edda"):
    „Und das [[wheel=Mühlrad]] klemmt schon wieder, zu allem Übel.“
}
{ flag("met_edda"):
    Edda wischt sich das Mehl von den Händen. „Schon wieder da? Der Mühlstein dreht sich nicht von allein.“
- else:
    Eine kräftige Frau, bis zu den Ellbogen weiß vor Mehl, blickt auf. „Fremde! In [[oljaer=Oljaer]], ausgerechnet. Ich bin Edda.“
    ~ setFlag("met_edda", true)
}
-> END

=== topic_name ===
„Edda. Meine Mutter hieß auch Edda, und deren Mutter ebenso. Wir sind keine einfallsreiche Familie.“
-> END

=== topic_job ===
„Ich bin die Müllerin. Der Stein im Hof mahlt jedes Korn [[wheat=Weizen]] auf der Scholle zu [[flour=Mehl]]. Das heißt, er würde, wenn ich Weizen hätte.“
-> END

=== topic_oljaer ===
„Sechs Häuser, eine Kapelle, eine Schenke und mehr Meinungen als Leute. Rook in der Schenke hört alles, falls ihr Klatsch sucht.“
-> END

=== topic_wheat ===
{
- quest("q_mill") == 0:
    „Der Sturm hat Tams halbes [[field=Feld]] platt gedrückt. Die Garben liegen da und verrotten. Bringt mir vier Bündel Weizen, und ich mahle euch Mehl daraus. Den Rest behalte ich für meine Mühe.“
    ~ setQuest("q_mill", 10)
- quest("q_mill") == 100:
    „Der Stein hat ordentlich zu tun, seit ihr die Garben gebracht habt. Danke.“
- has("wheat", 4):
    „Vier gute Garben! Her damit.“
    ~ take("wheat", 4)
    ~ give("flour", 3)
    „Bitte sehr, drei Säcke Mehl. Rook wird sie für sein [[feast=Fest]] wollen, darauf wette ich.“
    ~ setQuest("q_mill", 100)
- else:
    „Vier Garben, von Tams Feld hinter der Kapelle. Gebt acht auf den Schlamm.“
}
-> END

=== topic_field ===
„Tams Feld, draußen hinter der Kapelle. Die Garben liegen da herum wie Betrunkene.“
-> END

=== topic_flour ===
„Mehl kommt vom Weizen, Weizen kommt vom Feld, und das Feld kommt von harter Arbeit. Habt ihr Weizen, könnt ihr ihn selbst am Mühlstein mahlen: zwei Garben für einen Sack.“
-> END

=== topic_feast ===
„Rooks Erntefest. Jedes Jahr verspricht er Brot für das ganze Dorf, und jedes Jahr bettelt er im letzten Augenblick bei mir um Mehl.“
-> END

=== topic_well ===
„Die Kinder schwören, auf dem Grund des [[well=Brunnens]] glitzert etwas. Kinder schwören so einiges.“
-> END

=== topic_barrow ===
Eddas Miene verschließt sich. „Sprecht nicht vom Hügelgrab. Mutter Agathe in der Kapelle weiß mehr, als sie sagt.“
~ learn("lights")
-> END

=== topic_bye ===
„Passt auf das Mehl an euren Stiefeln auf.“
-> END

=== topic_unknown ===
Edda zuckt die Schultern. „Nie davon gehört.“
-> END

=== topic_wheel ===
{ quest("q_wheel") == 100:
    „Hört ihr, wie sie läuft! Der schönste Klang auf Oljaer.“
    -> END
}
{ flag("wheel_fixed"):
    „Ihr habt es geschafft! Hört ihr das? Sie dreht sich!“ Edda drückt euch einen Sack Mehl und eine Handvoll Münzen in die Hand. „Meine Großmutter hat die Schleusen gestellt und nie jemandem verraten, wie.“
    ~ give("flour", 2)
    ~ setQuest("q_wheel", 100)
    -> END
}
„Die Schleusenhebel an der Rückwand der Mühle, am Mühlgraben. Drei Stück. Meine Großmutter sagte immer: die äußeren hoch, der mittlere runter. Oder umgekehrt? Jedes Mal setze ich den Hof unter Wasser oder das Rad läuft trocken.“
{ quest("q_wheel") == 0:
    ~ setQuest("q_wheel", 10)
}
-> END
