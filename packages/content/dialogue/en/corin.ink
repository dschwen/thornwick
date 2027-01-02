// Corin, priest (ROADMAP 5): keeps vigil at Aumen's dark monument. After the fall he
// searches the docks camp for his sister Ilse, who lived in the east quarter.
=== greet ===
{ pflag("left_corin"):
    Corin turns back to his prayers. "Go with the light. Not with me."
    -> END
}
{
- flag("aumen_ruined"):
    Corin is going from tent to tent with a list in his hand, his robe grey with ash. "Have you seen a woman called Ilse? My [[sister]]. The east quarter, by the rope-walk. Please."
- flag("met_corin"):
    "The monument is still dark. I still pray. Will you [[join]] me, or only watch?"
- else:
    A young priest kneels at the foot of the plaza [[monument]], lips moving. "Forgive me. I'm Corin. I've prayed here four nights, and the stone hasn't answered once."
    ~ setFlag("met_corin", true)
}
-> END

=== topic_name ===
"Corin, of the Chapel of the Bright Stone. It used to be a busier chapel."
-> END

=== topic_job ===
"I tend the stone's light, or I did. Now I tend people who are frightened of the dark."
-> END

=== topic_monument ===
{ flag("crystal_aumen_seen"):
    "You've seen it close. Then you know it wasn't cracked or dropped; it was emptied. Whoever did it will do it again somewhere. I want to be there when they try. Let me [[join]] you."
- else:
    "Look at it closely, if you can bear to. Then come back and tell me what you saw."
}
-> END

=== topic_sister ===
{ flag("aumen_ruined"):
    "Ilse. Red hair, a rope-maker's hands. Tovin's writing down who got out, and she's not on his list. Not yet." He folds the paper. "I can't search the crater alone. If you're going down there, let me [[join]] you."
- else:
    "Ilse makes rope in the east quarter. She says the monument going dark is a story for children. I hope she's right."
}
-> END

=== topic_join ===
{ pflag("left_corin"):
    "I can't. Not now."
    -> END
}
{ inParty("corin"):
    "I'm with you."
    -> END
}
{ not flag("crystal_aumen_seen") and not flag("aumen_ruined"):
    "Not yet. See the [[monument]] first; then you'll know what we're walking into."
    -> END
}
{ recruit("priest"):
    He stands and brushes the dust from his knees. "The light goes where it's needed. So will I."
- else:
    "Your company is full. I'll keep praying for you from here."
}
-> END

=== topic_bye ===
"Light keep you."
-> END

=== topic_unknown ===
"I don't know. I'm sorry; I say that a lot lately."
-> END
