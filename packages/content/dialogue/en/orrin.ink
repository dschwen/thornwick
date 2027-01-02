=== greet ===
{ flag("strike_over") == "refugees":
    "Picks in our hands and pay in our pockets. I didn't think I'd live to see it."
    -> END
}
{ flag("strike_over") == "guild":
    Orrin looks at you and away. "You've done your work. We'll manage."
    -> END
}
{ flag("met_orrin"):
    "The road stays blocked until the guild talks to us."
- else:
    A broad-shouldered man with a scarred chin stands by the camp fire, arms folded. "You're not guild. Good. Orrin. I speak for the Aumen folk here, for what it's worth. We've shut the quarry road. It's a [[strike]], if folk who were never hired can strike."
    ~ setFlag("met_orrin", true)
}
-> END

=== topic_name ===
"Orrin. I was a mason in Aumen. I can cut stone better than half the guild."
-> END

=== topic_job ===
"None. That's the trouble. Vane won't hire a single one of us."
-> END

=== topic_strike ===
{ quest("q_strike") == 0:
    ~ setQuest("q_strike", 10)
}
{ flag("strike_side"):
    { flag("strike_side") == "refugees":
        "Talk to Vane. He won't hear it from us. He might from you."
    - else:
        "I know whose side you're on. Say what you came to say."
        { check("presence", 12):
            You tell him the guild won't bend, and that the camp can't eat a blockade. He listens, and the fight goes out of his shoulders. "All right. All right. We'll open the road." 
            ~ setFlag("strike_over", "guild")
            ~ addRep("drift_folk", -1)
        - else:
            "No. Not yet." He turns his back.
        }
    }
    -> END
}
"We block the road until Vane hires us at guild rates. [[join]] us, and he might listen. Or tell me I'm a fool. Everyone else has."
-> END

=== topic_join ===
{ flag("strike_side"):
    "You've chosen already."
    -> END
}
"Then you're one of us." He grips your hand hard. "Go and tell Vane."
~ setFlag("strike_side", "refugees")
~ addRep("drift_folk", 2)
~ addRep("miners_guild", -1)
-> END

=== topic_bye ===
"Keep warm."
-> END
