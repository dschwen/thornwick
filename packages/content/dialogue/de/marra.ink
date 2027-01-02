// Marra, Wirtin des Kalten Herds (deutsch). Dieselben Knoten wie dialogue/en/marra.ink.
=== greet ===
{ flag("met_marra"):
    „Wieder am Feuer? Setzt euch, setzt euch.“
- else:
    Eine breite Frau mit mehlweißem Haar winkt euch zum Feuer. „Tür zu, bevor die Kälte reinkommt! Willkommen im Kalten Herd, der wärmsten Stube auf [[vesk_tor=Vesk Tor]]. Ich bin Marra. Die Suppe ist heiß, die Betten sind sauber, und ich stelle keine Fragen.“
    ~ setFlag("met_marra", true)
}
-> END

=== topic_name ===
„Marra. Ich führe den Herd, seit mein Mann in den [[deep_cut=Tiefen Schnitt]] hinabgestiegen und nicht wieder heraufgekommen ist.“
-> END

=== topic_trade ===
„Schauen wir, was im Regal steht.“
~ shop()
-> END

=== topic_job ===
„Wirtin. Ich füttere Bergleute und höre ihnen zu. Das ist alles. Wenn ihr [[trade=handeln]] wollt: Brot, Bier und was die Fähre bringt.“
-> END

=== topic_deep_cut ===
„Die alte Mine. Tesk sagt, in den unteren Stollen bewegt sich etwas Kaltes, und eine verwilderte Rotte Gildenbergleute ist auch noch da unten. Er muss es wissen, er ist der Letzte, der noch hinabsteigt.“
~ learn("tesk")
-> END

=== topic_tesk ===
„Der alte Tesk. Meistens ist er am Mundloch, unter dem Steinbruch.“
-> END

=== topic_guild ===
„Vanes Gilde bezahlt meine Lizenz und trinkt mein Bier. Meine Meinung behalte ich in der Suppe.“
-> END

=== topic_refugees ===
„Ich füttere sie, wenn ich kann. Vane sagt, das sei schlecht fürs Geschäft.“ Sie schnaubt. „Es ist mein Geschäft.“
-> END

=== topic_bye ===
„Vorsicht, die Stufe ist vereist.“
-> END
