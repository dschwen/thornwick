=== greet ===
{ quest("q_deep_cut") == 20 and has("crew_ledger", 1):
    -> topic_ledger
}
{ flag("met_vane"):
    "Make it quick. The guild's time is expensive."
- else:
    A tall man in a dark fur-trimmed coat looks up from a desk stacked with tallies. "I don't know you. I am Harrow Vane, master of the Miners' [[guild]] of [[vesk_tor]]. If you are selling, no. If you are begging, the docks are that way."
    ~ setFlag("met_vane", true)
}
-> END

=== topic_name ===
"Harrow Vane. Master of the guild, fourth of my line."
-> END

=== topic_job ===
"I keep the guild in profit and the shard in order. Lately both are harder. The refugees have blocked the quarry road with their [[strike]]. The [[deep_cut]] is half lost to a crew who think they can mine without paying dues."
-> END

=== topic_guild ===
"Every pick on Vesk Tor answers to the guild. We keep the quarries safe, the ore honest and the [[vault]] locked."
-> END

=== topic_vault ===
"Our heart-stone is in the vault, where it has been for a hundred years. Ketter guards the door. Nobody has been inside since the last assay."
~ setFlag("w_vane", true)
{ quest("q_vesk") > 0 and quest("q_vesk") < 20:
    ~ setQuest("q_vesk", 20)
}
-> END

=== topic_stranger ===
"A stranger near the vault? Impossible. Ketter would have told me." He frowns anyway. "Ask the guards if you must. Quietly."
~ learn("ketter")
-> END

=== topic_crystal ===
-> topic_vault

=== topic_refugees ===
"Aumen's problem, not ours. The guild has no work for people who don't know which end of a pick is which."
-> END

=== topic_deep_cut ===
{ quest("q_deep_cut") == 0:
    "The old mine under the quarry. A crew of our own broke away and took the lower workings, and ice crawlers have come up with the cold. Bring me their [[ledger]], so I can prove to the assay what they've stolen, and the guild will pay you."
    ~ setQuest("q_deep_cut", 10)
- else:
    "The crew's [[ledger]]. Bring it to me."
}
-> END

=== topic_ledger ===
{ has("crew_ledger", 1):
    He turns the pages slowly, and his face goes from grey to white. "Three hundred tons. Under my nose." He closes it. "The guild pays its debts."
    ~ take("crew_ledger", 1)
    ~ give("gold", 120)
    ~ setQuest("q_deep_cut", 100)
- else:
    "Their tally book. It'll be wherever they sleep, down in the Deep Cut."
}
-> END

=== topic_bye ===
"Close the door. Heat costs money."
-> END

=== topic_strike ===
{ quest("q_strike") == 0:
    ~ setQuest("q_strike", 10)
}
{ flag("strike_over"):
    { flag("strike_over") == "refugees":
        "The Aumen folk are working the south face. At guild rates, as you made me promise." A pause. "They are better masons than ours. Don't repeat that."
    - else:
        "The road is open. The guild remembers its friends."
    }
    -> END
}
{ flag("strike_side") == "refugees":
    "You stand with them?" He steeples his fingers.
    { quest("q_deep_cut") == 100 or check("presence", 14):
        "Very well. The breakaway crew left me short of hands, and I am not a fool. Guild rates, a season's trial. Tell Orrin."
        ~ setFlag("strike_over", "refugees")
        ~ addRep("miners_guild", 1)
    - else:
        "Then you have nothing I need. Good day."
    }
    -> END
}
{ flag("strike_side") == "guild":
    "Talk Orrin round. I want the road open."
    -> END
}
"Those Aumen vagrants have shut the quarry road. Talk them out of it, and the guild will remember. Or take their side and see how far that gets you." He waits. "Will you [[break]] the strike for me?"
-> END

=== topic_break ===
{ flag("strike_side"):
    "You have chosen already."
    -> END
}
"Good. Orrin is their voice. Make him see sense."
~ setFlag("strike_side", "guild")
~ addRep("miners_guild", 2)
~ addRep("drift_folk", -1)
-> END
