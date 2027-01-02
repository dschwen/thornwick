// Dunmore, Hafenmeister von Vesk Tor (deutsch). Dieselben Knoten wie dialogue/en/dunmore.ink.
=== greet ===
{ flag("met_dunmore"):
    „Immer noch hier? Nach einer Woche kriecht einem die Kälte in die Knochen.“
- else:
    Ein schwerer Mann in drei Mänteln blinzelt dich unter einer verschneiten Kapuze an. „Von der Skua, was? Willkommen auf [[vesk_tor=Vesk Tor]]. Dunmore, Hafenmeister. Hier unterschreiben, nichts stehlen, und der Gilde aus dem Weg gehen.“
    ~ setFlag("met_dunmore", true)
    ~ learn("vesk_tor")
    ~ learn("guild")
}
-> END

=== topic_name ===
„Dunmore. Ich bin Hafenmeister, seit die Skua ein Ei war.“
-> END

=== topic_job ===
„Ich zähle das Erz hinaus und die Leute herein. Wenn du zurück in die Stadt willst, wecke ich dir die Skua: sag [[passage=Überfahrt]].“
-> END

=== topic_vesk_tor ===
„Steinbrüche oben am langen Hang, die Halle der [[guild=Gilde]] in der Mitte, die Mine unter allem. Und hier unten die [[refugees=Flüchtlinge]], jede Woche mehr.“
-> END

=== topic_guild ===
„Die Bergmannsgilde. Harrow Vane ist der Meister. Ihnen gehören die Brüche, die Mine, die Schanklizenz des Kalten Herds und das [[vault=Gewölbe]]. Das Wetter auch, wenn sie wüssten, wie man dafür kassiert.“
-> END

=== topic_vault ===
„Hinter der Gildenhalle, in den Fels gehauen. Ketter steht den ganzen Tag an der Tür. Ich würde es nicht versuchen.“
-> END

=== topic_refugees ===
„Leute aus Aumen. Ihr Himmel ist aus den Fugen, also sind sie zu unserem gekommen. Die Gilde stellt sie nicht ein und füttert sie nicht. Da ist eine Kleine, [[pip=Pip]], die alles sieht, was auf dieser Scherbe passiert.“
-> END

=== topic_pip ===
„Läuft im Lager an den Docks herum. Scharfe Augen. Frag sie irgendwas.“
-> END

=== topic_stranger ===
„Fremde? Ihr seid die Fremden. Frag die Kleine, [[pip=Pip]]. Sie beobachtet die Nachtfähren.“
-> END

=== topic_passage ===
„Zurück nach Aumen? Zweihundert Kronen, und die Skua gehört euch für die Nacht. Sag [[sail=ablegen]].“
-> END

=== topic_sail ===
{ gold() < 200:
    „Zweihundert. Die Hälfte nimmt die Gilde, den Rest der Drache.“
    -> END
}
„Skua! Fahrgäste für die Stadt!“
~ sail("vesk_tor_aumen")
-> END

=== topic_bye ===
„Pass auf das Eis auf.“
-> END
