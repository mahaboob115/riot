/**
 * On-device Privacy-Preserving AI & Bot Assistant module.
 * Runs 100% locally on the user's browser without sending any chat content to cloud AI servers.
 */

export interface SmartReplySuggestion {
  text: string;
}

export function generateSmartReplies(lastMessageText: string): string[] {
  if (!lastMessageText || !lastMessageText.trim()) return [];
  const text = lastMessageText.toLowerCase().trim();

  // Greetings
  if (/^(hi|hello|hey|good morning|good evening|sup|yo)\b/.test(text)) {
    return ['Hey! 👋', 'Hello! How are you?', 'Hi there!'];
  }
  // Questions
  if (text.endsWith('?') || /^(where|when|who|what|why|how|are you|is it|can you|could you)\b/.test(text)) {
    if (/when|what time/i.test(text)) {
      return ['In a few minutes', 'Let me check my schedule', 'Around 5 PM'];
    }
    if (/where/i.test(text)) {
      return ['At home', 'On my way', 'Almost there'];
    }
    if (/can you|could you|would you|are you free/i.test(text)) {
      return ['Sure, I can!', 'Sorry, I am busy right now', 'Let me get back to you soon'];
    }
    return ['Yes, definitely!', 'No, not yet', 'Not sure, let me check'];
  }
  // Gratitude
  if (/thank|thanks|thx|appreciate/i.test(text)) {
    return ["You're welcome! 😊", 'Anytime!', 'No problem at all!'];
  }
  // Confirmations
  if (/ok|okay|cool|awesome|great|perfect|done/i.test(text)) {
    return ['Sounds good! 👍', 'Great!', 'See you soon'];
  }
  // General pleasantries
  return ['Got it!', 'Sounds good! 👍', 'Thanks for letting me know'];
}


// Local bot command evaluator
export interface BotResult {
  isCommand: boolean;
  replyText?: string;
  action?: 'poll' | 'task';
  pollData?: { question: string; options: string[] };
  taskData?: { title: string; items: string[] };
}

export function evaluateBotCommand(input: string): BotResult {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return { isCommand: false };

  // /calc <expression>
  if (trimmed.startsWith('/calc ')) {
    const expr = trimmed.slice(6).trim();
    try {
      if (/^[0-9+\-*/().\s^%]+$/.test(expr)) {
        // Safe evaluation of simple math
        const res = Function(`"use strict"; return (${expr})`)();
        return { isCommand: true, replyText: `🔢 Result: ${expr} = ${res}` };
      }
      return { isCommand: true, replyText: '⚠️ Invalid math expression. Only numbers and + - * / ( ) are allowed.' };
    } catch {
      return { isCommand: true, replyText: '⚠️ Error calculating expression.' };
    }
  }

  // /flip
  if (trimmed === '/flip') {
    const coin = Math.random() < 0.5 ? 'Heads 🪙' : 'Tails 🪙';
    return { isCommand: true, replyText: `🎲 Coin flip: ${coin}` };
  }

  // /dice
  if (trimmed === '/dice') {
    const num = Math.floor(Math.random() * 6) + 1;
    return { isCommand: true, replyText: `🎲 Rolled a dice: ${num}` };
  }

  // /poll "Question" "Opt 1" "Opt 2" ...
  if (trimmed.startsWith('/poll')) {
    const parts = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
    const clean = parts.slice(1).map((p) => p.replace(/^"|"$/g, '').trim()).filter(Boolean);
    if (clean.length >= 3) {
      return {
        isCommand: true,
        action: 'poll',
        pollData: { question: clean[0], options: clean.slice(1) },
      };
    }
    return { isCommand: true, replyText: 'ℹ️ Usage: /poll "Question" "Option 1" "Option 2" ["Option 3"...]' };
  }

  // /task "Title" "Item 1" "Item 2" ...
  if (trimmed.startsWith('/task')) {
    const parts = trimmed.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
    const clean = parts.slice(1).map((p) => p.replace(/^"|"$/g, '').trim()).filter(Boolean);
    if (clean.length >= 2) {
      return {
        isCommand: true,
        action: 'task',
        taskData: { title: clean[0], items: clean.slice(1) },
      };
    }
    return { isCommand: true, replyText: 'ℹ️ Usage: /task "Task Checklist Title" "Item 1" "Item 2"...' };
  }

  // /ai or /help
  if (trimmed.startsWith('/ai ') || trimmed === '/ai') {
    const query = trimmed.slice(4).trim();
    if (!query) {
      return { isCommand: true, replyText: '🤖 Privacy-First Local Assistant:\nType `/ai <question>` to get on-device answers, or try `/calc`, `/poll`, `/task`, `/flip`, `/dice`.' };
    }
    // Privacy-preserving smart assistant heuristic
    if (/time|date/i.test(query)) {
      return { isCommand: true, replyText: `🤖 Current local time: ${new Date().toLocaleTimeString()} (${new Date().toLocaleDateString()})` };
    }
    if (/who am i|my key|my username/i.test(query)) {
      return { isCommand: true, replyText: '🤖 You are connected via end-to-end encrypted session with non-extractable keys.' };
    }
    return { isCommand: true, replyText: `🤖 Assistant (On-Device): I received your prompt "${query}". All encryption and computations run 100% locally on your machine!` };
  }

  return { isCommand: false };
}
