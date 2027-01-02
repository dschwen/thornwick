// Ysra, Kapitänin der Skua (deutsch). Dieselben Knoten wie dialogue/en/ysra.ink.
=== greet ===
{ flag("met_ysra"):
    „Das Eis ist abgeklopft, die Flügel sind warm. Hinaus zum Eis?“
- else:
    Eine drahtige Frau in Pelzen und Fliegerkappe stampft auf dem Pier den Schnee von den Stiefeln. Neben ihr liegt ein schmales weißes Himmelsschiff, die Flügel voller Reif. „Ysra, Herrin der [[skua=Skua]]. Ich fliege die kalte Strecke nach [[vesk_tor=Vesk Tor]]. Die Leute nennen es den langen Weg ins Nirgendwo.“
    ~ setFlag("met_ysra", true)
    ~ learn("vesk_tor")
}
-> END

=== topic_name ===
„Ysra. Nur der eine Name. Er ist kurz, damit er nicht einfriert.“
-> END

=== topic_job ===
„Ich fliege Erz herein und Leute hinaus. Neuerdings eher Leute herein: jeder zweite Fahrgast kommt aus der Stadt und weiß nicht wohin. Die [[passage=Überfahrt]] kostet zweihundert Kronen.“
-> END

=== topic_skua ===
„Eisläuferin. Ihr Drache ist auf Vesk Tor geschlüpft und spürt die Kälte nicht. Sie ist langsam, aber sie war noch nie zu spät.“
-> END

=== topic_vesk_tor ===
„Ein Berg mit einer Stadt daran. Die Bergmannsgilde führt ihn, und zwar streng. Wenn du hinfliegst, hüte dich vor der Gilde und fass ihr [[vault=Gewölbe]] nicht an.“
-> END

=== topic_vault ===
„Die Gilde hält ihren Herzstein im Berg verschlossen. Niemand sieht ihn außer Harrow Vane und den Wachen. So mögen sie es.“
-> END

=== topic_stranger ===
{ flag("trail_vesk"):
    „Ein vermummtes Mädchen mit einer Tasche, gebucht auf ‚S. Vey‘? Im Voraus bezahlt und noch nicht geflogen. Wer sie auch ist, sie hat es nicht eilig. Oder sie wartet auf etwas.“
- else:
    „Ich sehe viele Kapuzen. Wo ich hinfliege, ist es kalt.“
}
-> END

=== topic_passage ===
„Zweihundert Kronen, elf Stunden, und nimm einen Mantel mit. Sag [[sail=ablegen]].“
-> END

=== topic_sail ===
{ gold() < 200:
    „Zweihundert Kronen. Die Skua frisst Fisch fassweise.“
    -> END
}
„Leinen los! Flügel hoch!“
~ sail("aumen_vesk_tor")
-> END

=== topic_bye ===
„Halt dich warm.“
-> END
