=== greet ===
{ flag("ending_help") or flag("ending_confront"):
    -> epilogue
}
{ flag("met_rook"):
    "Welcome back to the Wandering Lantern! Ale's cold, gossip's warm."
    { quest("q_fishing") == 0:
        "And the fishing [[contest]]'s on, if you've the patience."
    }
- else:
    A lean man polishing a mug grins at you. "Travellers! Welcome to the Wandering Lantern, finest — and only — inn in [[oljaer]]. Name's Rook." Somewhere under the floorboards, something squeaks. He winces. "Pay that no mind. Or — actually — ask me about the [[cellar]]."
    ~ setFlag("met_rook", true)
}
-> END

=== topic_name ===
"Rook. Like the bird. Loud, clever, and fond of shiny things."
-> END

=== topic_job ===
"I keep the inn. Food, drink, a bed by the hearth for weary feet. Ask me to [[trade]] if you need supplies. And I'm planning the harvest [[feast]] — or trying to, with rats in my [[cellar]]."
-> END

=== topic_trade ===
"Let's see what I've got."
~ shop()
-> END

=== topic_rooms ===
"The guest bed by the hearth is yours whenever you need it. Lie down and the night passes."
-> END

=== topic_oljaer ===
"Quiet village. Too quiet lately — the [[bandits]] out past the chapel field, wolves in the woods below the barrow hill, and those [[lights]] over the old barrow. And if it's all too small for you, there's the [[ferry]]."
-> END

=== topic_feast ===
{
- quest("q_feast") == 0:
    "The harvest feast is in three days and I've no bread! Bake me three loaves at my [[oven]] and I'll pay handsomely. You'll need [[flour]] from Edda and water from the [[well]]."
    ~ setQuest("q_feast", 10)
- quest("q_feast") == 100:
    "Best feast in years, thanks to you."
- has("bread", 3):
    "Three loaves, golden as the sun!"
    ~ take("bread", 3)
    ~ setQuest("q_feast", 100)
    "Here's your pay, and my thanks."
- else:
    "Three loaves of bread. Flour and water at the oven — even Selka could manage it." 
}
-> END

=== topic_cellar ===
{
- quest("q_rats") == 0:
    "Rats. Big as cats, some of them, and bold with it. They came up in the spring, when the ground shook, and they've had half my apples and all my patience. I'd go down myself, but one bit Pell clean through his boot."
    "Clear them out and I'll pay you, and the room's yours for nothing. Here — the key to the trapdoor behind the bar. Mind the big one."
    ~ give("cellar_key", 1)
    ~ setQuest("q_rats", 10)
- quest("q_rats") == 10:
    "Still squeaking down there. The trapdoor's behind the bar, by the beds. Take a lamp — no, there's one at the bottom. Take a sword."
- quest("q_rats") == 20:
    "Quiet? Truly quiet? Bless you. Here's your pay — and a pint, whenever you want one."
    ~ setQuest("q_rats", 100)
- else:
    "Not a squeak since. Best cellar on the shard again."
}
{ has("rooks_ring", 1):
    You hold out the silver ring you found in the nest. Rook goes very still. "That's my mother's. I thought I'd dropped it down the well years back." He closes his hand around it. "The little thieves. Take this — no arguing."
    ~ take("rooks_ring", 1)
    ~ give("gold", 20)
}
{ flag("cellar_crack_seen") and not flag("rook_told_crack"):
    "And what did the rats come up through? Ask me about the [[crack]], if you saw one. I'm afraid to know."
}
-> END

=== topic_crack ===
{ flag("cellar_crack_seen"):
    "Warm air, and a glow like a lamp behind glass?" He sets the mug down. "The old folk say a crystal sits in Oljaer's heart and keeps us where we are. If the rock's splitting, something's wrong with it. Mother Agathe has been praying about the old [[barrow]] every night — maybe she knows more."
    ~ setFlag("rook_told_crack", true)
    ~ learn("barrow")
- else:
    "A crack? Where?"
}
-> END

=== topic_oven ===
"The oven in the corner. Flour and a flask of water makes two loaves. Don't burn my inn down."
-> END

=== topic_well ===
"Folk say something shiny lies at the bottom of the well. You'd need a [[rope]] to reach it. Lucky for you, I sell rope."
{ quest("q_well") == 0:
    ~ setQuest("q_well", 10)
}
-> END

=== topic_rope ===
"Good hemp rope, five crowns. Ask me to trade."
-> END

=== topic_bandits ===
{
- quest("q_ledger") == 0:
    "Bandits camp out past the chapel field, by the old oaks. They robbed my cart last week — took my [[ledger]] with every debt on the shard written in it!"
    ~ setQuest("q_ledger", 10)
- else:
    "Past the chapel field, by the old oaks. Look for their campfire smoke. Careful — they have a bowman."
}
-> END

=== topic_ledger ===
{
- quest("q_ledger") == 100:
    "My ledger, safe at last. Half the shard owes me ale money."
- has("ledger", 1):
    "My ledger! You found it!"
    ~ take("ledger", 1)
    ~ setQuest("q_ledger", 100)
- else:
    "A red leather book. The bandits likely locked it in a chest. Brenna looks like she could pick a lock."
}
-> END

=== topic_lights ===
"Green lights, dancing over the barrow on the hill above the mill. Mother Agathe has been praying about it every night."
~ learn("barrow")
-> END

=== topic_barrow ===
"An old tomb under the hill above the mill. Sealed long before my grandfather's time. Ask Agathe."
-> END

=== topic_bye ===
"Come back thirsty!"
-> END

=== topic_unknown ===
"Can't help you with that, friend. More ale?"
-> END

=== topic_ferry ===
"Captain Maelis moors the Wyrmwind at the sky-pier, down the pier road, past the tavern, to the edge. Only way off Oljaer, unless you've wings. She charges a hundred and fifty crowns, mind — more than most here see in a season."
{ quest("q_passage") == 0:
    ~ setQuest("q_passage", 10)
}
-> END

=== topic_stranger ===
{ flag("crystal_oljaer_seen") or flag("w_rook"):
    "There was a girl. Young — younger than you — took the guest bed for three nights, paid in Aumen silver and never once took her hood down. Asked me about the old barrow, and about the Warden's stone, like she'd read about it in a book. Coughed into her sleeve when she thought no one was listening. Left without settling for her last ale, now I think of it. Ask Maelis; nobody leaves Oljaer but by her ship."
    ~ setFlag("w_rook", true)
- else:
    "Plenty of strangers in a tavern. Which one?"
}
-> END

=== epilogue ===
~ setFlag("epi_rook", true)
{ flag("ending_help"):
    "Heroes of the Wandering Lantern!" Rook slaps the bar. "First round's on the house. Second too. There's a girl from Far Lantern who comes in on the ferry sometimes — puts a little light back in the crack under my cellar every time. Sweetest thing."
- else:
    Rook sets a mug down in front of you without a word. "On the house." He polishes it for a while. "The crack under the cellar's stopped glowing. Folk say that's good. Folk say a lot of things."
}
-> END

=== topic_contest ===
{ quest("q_fishing") == 100:
    "You've had your prize. Leave some fish for the rest of us."
    -> END
}
{ quest("q_fishing") == 20:
    { has("ghost_carp", 1):
        Rook's eyes go round. "A ghost carp. A real one. Nobody's landed one of those in ten years!" He rings the bar bell. "First prize, and drinks on the house!"
        ~ give("gold", 30)
    - else:
        "Two fine trout! Second prize. A ghost carp would have taken first. They only bite at night."
    }
    ~ setQuest("q_fishing", 100)
    -> END
}
{ quest("q_fishing") == 10:
    "Two trout to enter. The pond's out past the tavern. Night's best, if you want the big ones."
    -> END
}
"Every spring, the Wandering Lantern's fishing contest. Bring me two trout from the pond and you're entered. Here, take a rod."
~ give("fishing_rod", 1)
~ setQuest("q_fishing", 10)
-> END
