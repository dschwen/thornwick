=== greet ===
{ flag("met_agathe"):
    "Peace be with you, child."
- else:
    An old woman in white robes rises from prayer. "Welcome, travellers. I am Mother Agathe. The chapel is open to all who come in peace."
    ~ setFlag("met_agathe", true)
}
-> END

=== topic_name ===
"Agathe. The children call me Mother, and I have stopped correcting them."
-> END

=== topic_job ===
"I keep the chapel, tend the sick and ring the [[bell]] — when it works. Lately I pray about the [[lights]]."
-> END

=== topic_bell ===
{
- quest("q_bell") == 0:
    "The bell rope frayed and snapped at midsummer. If you could bring a new [[rope]] and fix it to the bell in the yard, the whole shard would hear us again."
    ~ setQuest("q_bell", 10)
- quest("q_bell") == 100:
    "Listen — you can hear it from the mill. Thank you."
- quest("q_bell") == 20:
    "I heard it ring! Bless you. Take these — you will need them more than I."
    ~ give("healing_potion", 2)
    ~ setQuest("q_bell", 100)
- else:
    "Use a rope on the bell frame in the chapel yard. Rook sells rope."
}
-> END

=== topic_rope ===
"Rook at the tavern sells good hemp rope."
-> END

=== topic_lights ===
{
- quest("q_barrow") == 0:
    "Green fire above the old [[barrow]] on the hill above the mill. The dead do not rest there. Something has woken them. Old Wennick, the [[hermit]] out in the far woods, once guarded the barrow's key."
    ~ setQuest("q_barrow", 10)
- else:
    "The lights still burn. Seek Wennick in the far woods. Follow his campfire smoke."
}
-> END

=== topic_barrow ===
-> topic_lights

=== topic_hermit ===
"Wennick. He lives by a campfire out in the far woods, where you see the smoke rise, and talks to crows. He knew the barrow before any of us were born."
-> END

=== topic_warden ===
{
- quest("q_barrow") == 40:
    Agathe closes her eyes. "The Hollow Warden, laid to rest at last. The lights are gone. Oljaer owes you more than it can pay — but take this."
    ~ setQuest("q_barrow", 100)
- quest("q_barrow") == 100:
    "The barrow is quiet. You did that."
- else:
    "The Warden was the barrow's guardian once. If he walks again, may the light protect you."
}
-> END

=== topic_bye ===
"Go in peace."
-> END

=== topic_unknown ===
"That is not something I know about, child."
-> END
