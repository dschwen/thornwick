=== greet ===
{ flag("met_wennick"):
    "Back again. The crows told me you would be."
- else:
    A wiry old man in a coat of patched furs squints at you over his fire. "Visitors. The crows said there'd be visitors. I'm Wennick."
    ~ setFlag("met_wennick", true)
}
-> END

=== topic_name ===
"Wennick. Once Warden's-Ward Wennick, when there were titles. Now just Wennick."
-> END

=== topic_job ===
"I watch. The woods, the crows, the [[barrow]]. Someone has to."
-> END

=== topic_barrow ===
{ quest("q_barrow") >= 20:
    "You have the key. The [[lever]] in the east hall opens the [[warden]]'s gate."
    -> END
}
"So Agathe sent you. Good. The barrow is the tomb of the [[warden]], who guarded this valley a thousand years ago. Something has woken him."
Wennick fumbles in his coat and holds out a green-bronze key.
* [Take the key]
    ~ give("barrow_key", 1)
    { quest("q_barrow") == 0:
        ~ setQuest("q_barrow", 10)
    }
    ~ setQuest("q_barrow", 20)
    "The entrance is on the north hill. The gate to his hall opens with a [[lever]] in the east hall. Go with the light."
    -> END
* [Not yet]
    "When you're ready, then."
    -> END

=== topic_warden ===
"He was the valley's guardian, and the guardian's curse is that he cannot stop guarding. Lay him to rest, and tell Agathe."
-> END

=== topic_lever ===
"In the north-east hall of the barrow. Old mechanisms, but they turn."
-> END

=== topic_lights ===
-> topic_barrow

=== topic_bye ===
"The crows will watch you go."
-> END

=== topic_unknown ===
Wennick stares into the fire and says nothing.
-> END
