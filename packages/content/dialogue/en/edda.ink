// Edda, miller of Oljaer. Knots named topic_<keyword> answer keywords.
=== greet ===
{ quest("q_wheel") == 0 and flag("met_edda"):
    "And the [[wheel]]'s stuck again, on top of everything."
}
{ flag("met_edda"):
    Edda wipes flour from her hands. "Back again? The millstone doesn't turn itself."
- else:
    A broad woman white to the elbows with flour looks up. "Strangers! In [[oljaer]], of all places. I'm Edda."
    ~ setFlag("met_edda", true)
}
-> END

=== topic_name ===
"Edda. My mother was Edda too, and hers. We're not an imaginative family."
-> END

=== topic_job ===
"I'm the miller. That stone in the yard grinds every grain of [[wheat]] on the shard into [[flour]]. Or it would, if I had any wheat."
-> END

=== topic_oljaer ===
"Six houses, a chapel, a tavern and more opinions than people. Rook at the tavern hears everything, if you want gossip."
-> END

=== topic_wheat ===
{
- quest("q_mill") == 0:
    "The storm flattened half of Tam's [[field]]. The sheaves are lying there rotting. Bring me four bundles of wheat and I'll grind you flour from them — I'll keep the rest for my trouble."
    ~ setQuest("q_mill", 10)
- quest("q_mill") == 100:
    "The stone's been busy since you brought those sheaves. Thank you."
- has("wheat", 4):
    "Four good sheaves! Give them here."
    ~ take("wheat", 4)
    ~ give("flour", 3)
    "There — three sacks of flour. Rook will want them for his [[feast]], I'd wager."
    ~ setQuest("q_mill", 100)
- else:
    "Four sheaves, from Tam's field out behind the chapel. Mind the mud."
}
-> END

=== topic_field ===
"Tam's field, out past the chapel. You'll see the sheaves lying about like drunkards."
-> END

=== topic_flour ===
"Flour comes from wheat, and wheat comes from fields, and fields come from hard work. If you have wheat, you can grind it yourself at the millstone — two sheaves to a sack."
-> END

=== topic_feast ===
"Rook's harvest feast. Every year he promises bread for the whole village, every year he begs me for flour at the last moment."
-> END

=== topic_well ===
"Children swear something glints at the bottom of the [[well]]. Children swear lots of things."
-> END

=== topic_barrow ===
Edda's face closes. "Don't speak of the barrow. Mother Agathe at the chapel knows more than she says."
~ learn("lights")
-> END

=== topic_bye ===
"Mind the flour on your boots."
-> END

=== topic_unknown ===
Edda shrugs. "Never heard of it."
-> END

=== topic_wheel ===
{ quest("q_wheel") == 100:
    "Listen to her go! Best sound in Oljaer."
    -> END
}
{ flag("wheel_fixed"):
    "You did it! Hear that? She's turning!" Edda presses a sack of flour and a handful of coins on you. "My grandmother set those sluices, and she never told a soul how."
    ~ give("flour", 2)
    ~ setQuest("q_wheel", 100)
    -> END
}
"The sluice levers, along the back wall by the millrace. Three of them. My grandmother always said: the ends up, the middle down. Or was it the other way round? Every time I try, I flood the yard or starve the wheel."
{ quest("q_wheel") == 0:
    ~ setQuest("q_wheel", 10)
}
-> END
