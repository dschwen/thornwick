// Harrow Vane, Meister der Bergmannsgilde (deutsch). Dieselben Knoten wie dialogue/en/harrow_vane.ink.
=== greet ===
{ quest("q_deep_cut") == 20 and has("crew_ledger", 1):
    -> topic_ledger
}
{ flag("met_vane"):
    „Fass dich kurz. Die Zeit der Gilde ist teuer.“
- else:
    Ein großer Mann in einem dunklen, pelzbesetzten Mantel blickt von einem Tisch voller Strichlisten auf. „Ich kenne euch nicht. Ich bin Harrow Vane, Meister der [[guild=Bergmannsgilde]] von [[vesk_tor=Vesk Tor]]. Wenn ihr etwas verkaufen wollt: nein. Wenn ihr bettelt: die Docks sind dort.“
    ~ setFlag("met_vane", true)
}
-> END

=== topic_name ===
„Harrow Vane. Meister der Gilde, der vierte meines Hauses.“
-> END

=== topic_job ===
„Ich halte die Gilde im Gewinn und die Scherbe in Ordnung. Beides ist schwerer geworden. Der [[deep_cut=Tiefe Schnitt]] ist halb verloren an eine Rotte, die meint, man könne ohne Abgaben schürfen.“
-> END

=== topic_guild ===
„Jede Hacke auf Vesk Tor untersteht der Gilde. Wir halten die Brüche sicher, das Erz ehrlich und das [[vault=Gewölbe]] verschlossen.“
-> END

=== topic_vault ===
„Unser Herzstein liegt im Gewölbe, seit hundert Jahren. Ketter bewacht die Tür. Seit der letzten Probe war niemand drin.“
~ setFlag("w_vane", true)
{ quest("q_vesk") > 0 and quest("q_vesk") < 20:
    ~ setQuest("q_vesk", 20)
}
-> END

=== topic_stranger ===
„Eine Fremde am Gewölbe? Unmöglich. Ketter hätte es mir gesagt.“ Er runzelt trotzdem die Stirn. „Fragt die Wachen, wenn es sein muss. Leise.“
~ learn("ketter")
-> END

=== topic_crystal ===
-> topic_vault

=== topic_refugees ===
„Aumens Problem, nicht unseres. Die Gilde hat keine Arbeit für Leute, die nicht wissen, welches Ende der Hacke welches ist.“
-> END

=== topic_deep_cut ===
{ quest("q_deep_cut") == 0:
    „Die alte Mine unter dem Steinbruch. Eine Rotte unserer eigenen Leute hat sich abgespalten und die unteren Stollen genommen, und mit der Kälte sind Eiskriecher heraufgekommen. Bringt mir ihr [[ledger=Zählbuch]], damit ich der Probe beweisen kann, was sie gestohlen haben, und die Gilde bezahlt euch.“
    ~ setQuest("q_deep_cut", 10)
- else:
    „Das [[ledger=Zählbuch]] der Rotte. Bringt es mir.“
}
-> END

=== topic_ledger ===
{ has("crew_ledger", 1):
    Er blättert langsam, und sein Gesicht wird von grau zu weiß. „Dreihundert Tonnen. Unter meiner Nase.“ Er klappt es zu. „Die Gilde bezahlt ihre Schulden.“
    ~ take("crew_ledger", 1)
    ~ give("gold", 120)
    ~ setQuest("q_deep_cut", 100)
- else:
    „Ihr Zählbuch. Es liegt dort, wo sie schlafen, unten im Tiefen Schnitt.“
}
-> END

=== topic_bye ===
„Tür zu. Wärme kostet Geld.“
-> END
