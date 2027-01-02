=== greet ===
{ flag("met_brannoc"):
    Brannoc grunts without looking up from the anvil.
- else:
    A huge man, arms like oak roots, sets down his tongs. "Brannoc. Smith. You want something forged or mended, you ask. You want to [[trade]], you pay."
    ~ setFlag("met_brannoc", true)
}
-> END

=== topic_name ===
"Brannoc. Said it already."
-> END

=== topic_job ===
"Smith. Blades, armour, nails, hinges. I'd do more if I had my [[hammer]]. And [[iron]]."
-> END

=== topic_trade ===
"Look, but don't touch the hot ones."
~ shop()
-> END

=== topic_hammer ===
{
- quest("q_hammer") == 0:
    "My good hammer. Dropped it running from the [[wolves]] up by their den, in the woods at the foot of the barrow hill. Bring it back and I'll make it worth your while."
    ~ setQuest("q_hammer", 10)
- quest("q_hammer") == 100:
    "Sings like a bell on the anvil, that hammer. Thanks again."
- has("smith_hammer", 1):
    Brannoc's face splits in a grin. "My hammer!"
    ~ take("smith_hammer", 1)
    ~ give("iron_helm", 1)
    "Here — a helm. Forged it myself. Keeps the brains in."
    ~ setQuest("q_hammer", 100)
- else:
    "In the wolf woods, below the barrow hill. Watch for the pack."
}
-> END

=== topic_iron ===
{
- quest("q_iron") == 0:
    "Ore. I need ore. There's some in the rocks of the hills, and they say the barrow's full of it. Three lumps of [[iron]] ore and I'll forge you something special."
    ~ setQuest("q_iron", 10)
- quest("q_iron") == 100:
    "That steel serving you well?"
- has("iron_ore", 3):
    "Good ore. Heavy. Give it here."
    ~ take("iron_ore", 3)
    ~ give("steel_sword", 1)
    "Steel. Best I've made in a year. Don't get it killed."
    ~ setQuest("q_iron", 100)
- else:
    "Three lumps. Look in the hills, or the barrow if you're brave."
}
-> END

=== topic_forge ===
"Use the forge if you like. Two ore and a lump of [[coal]] makes an ingot; two ingots makes a sword, if you've the arm for it."
-> END

=== topic_coal ===
"Rook sells coal. Don't ask me why an innkeeper sells coal."
-> END

=== topic_wolves ===
"Big grey brutes. The den's in the woods below the barrow hill. Tam's been losing sheep."
-> END

=== topic_bye ===
Brannoc nods once and goes back to his work.
-> END

=== topic_unknown ===
"Don't know. Don't care."
-> END
