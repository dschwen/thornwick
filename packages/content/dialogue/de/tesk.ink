// Tesk, der letzte Bergmann im Tiefen Schnitt (deutsch). Dieselben Knoten wie dialogue/en/tesk.ink.
=== greet ===
{ flag("met_tesk"):
    „Wieder zurück fürs Dunkel, was?“
- else:
    Ein alter Bergmann mit einer Lampe an der Kappe sitzt auf einer Kiste am Mundloch der Mine und schnitzt. „Ihr wollt also in den [[deep_cut=Tiefen Schnitt]]. Alle wollen etwas von ihm. Tesk. Vierzig Jahre unter Tage.“
    ~ setFlag("met_tesk", true)
}
-> END

=== topic_name ===
„Tesk. Nur Tesk. Den Rest hat die Mine genommen.“
-> END

=== topic_job ===
„Ich steige hinab, schaue und steige wieder hinauf. Ich bin der Letzte, der das tut. Der Rest der Mannschaft ist [[broke=abtrünnig]] geworden.“
-> END

=== topic_deep_cut ===
„Drei Sohlen. Die obere ist sicher genug. In der mittleren nisten die [[crawlers=Kriecher]], und die Abtrünnigen halten die unteren Stollen. Dahinter, im alten Nordstollen, ist etwas Kaltes, das nicht atmet.“
-> END

=== topic_broke ===
„Gildenbergleute, die Vanes Abgaben satt hatten. Sie haben die unteren Stollen genommen und behalten das Erz für sich. Die würden dir eher eine Hacke reinrammen als reden.“
-> END

=== topic_crawlers ===
„Eiskriecher. Bleiche Dinger, nur Beine. Ihr Biss wird schlecht in einem. Nehmt etwas gegen Gift mit. Dünnt ihr [[nest=Nest]] aus, und es soll euer Schaden nicht sein.“
-> END

=== topic_bye ===
„Lass die Lampe brennen.“
-> END

=== topic_nest ===
{ quest("q_nest") == 100:
    „Still wie in einer Kapelle da unten. Fast.“
    -> END
}
{ quest("q_nest") == 20:
    „Fünf Stück? Das hält sie eine Saison lang unten.“ Er zählt Münzen aus einer Blechdose. „Von einem dankbaren alten Mann.“
    ~ setQuest("q_nest", 100)
    -> END
}
{ quest("q_nest") == 10:
    „Fünf mindestens. Die mittlere Sohle.“
    -> END
}
„Sie brüten in der mittleren Sohle. Tötet fünf, und der Rest zieht sich eine Weile in die kalten Flöze zurück.“
~ setQuest("q_nest", 10)
-> END
