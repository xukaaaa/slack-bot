/**
 * Slack Helper Functions
 * Utilities for interacting with Slack API
 */

/**
 * Download image from Slack private URL
 * @param {WebClient} client - Slack WebClient instance
 * @param {string} url - Private file URL
 * @returns {Promise<string|null>} Base64 encoded image or null if failed
 */
export async function downloadSlackImage(client, url) {
  try {
    // Slack requires Authorization header with bot token
    const response = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${client.token}`
      }
    });

    if (!response.ok) {
      console.error('Failed to download image:', response.status, url);
      return null;
    }

    const arrayBuffer = await response.arrayBuffer();

    // Check file size (limit 20MB)
    if (arrayBuffer.byteLength > 20 * 1024 * 1024) {
      console.warn('Image too large (>20MB), skipping:', url);
      return null;
    }

    const base64 = Buffer.from(arrayBuffer).toString('base64');
    return base64;
  } catch (error) {
    console.error('Error downloading image:', error.message);
    return null;
  }
}

/**
 * Get all messages in a thread
 * @param {WebClient} client - Slack WebClient instance
 * @param {string} channel - Channel ID
 * @param {string} threadTs - Thread timestamp
 * @returns {Promise<Array>} Array of formatted messages
 */
export async function getThreadMessages(client, channel, threadTs) {
  try {
    const result = await client.conversations.replies({
      channel: channel,
      ts: threadTs,
      limit: 1000 // Lấy tối đa 1000 messages (full thread)
    });

    if (!result.ok) {
      console.error('Failed to fetch thread messages:', result.error);
      return [];
    }

    // Get unique user IDs
    const uniqueUserIds = [...new Set(
      result.messages
        .map(msg => msg.user || msg.bot_id)
        .filter(id => id && id !== 'unknown')
    )];

    // Batch fetch user info (parallel)
    const userInfoMap = {};
    if (uniqueUserIds.length > 0) {
      const userInfoPromises = uniqueUserIds.map(async (userId) => {
        try {
          const userInfo = await client.users.info({ user: userId });
          return {
            id: userId,
            name: userInfo.user.real_name || userInfo.user.name,
            email: userInfo.user.profile?.email || 'no-email'
          };
        } catch (error) {
          console.error(`Failed to fetch user info for ${userId}:`, error.message);
          return { id: userId, name: userId, email: 'no-email' }; // Fallback to ID
        }
      });

      const userInfos = await Promise.all(userInfoPromises);
      userInfos.forEach(info => {
        userInfoMap[info.id] = { name: info.name, email: info.email };
      });
    }

    // Format messages thành context cho AI
    // Loại bỏ bot mention tag
    const formattedMessages = result.messages.map(msg => {
      let content = msg.text || '';
      // Remove bot mention (e.g., <@U0ABQA93VK7>)
      content = content.replace(/<@[A-Z0-9]+>/g, '').trim();

      const userId = msg.user || msg.bot_id || 'unknown';
      const userInfo = userInfoMap[userId] || { name: userId, email: 'no-email' };

      // Extract image files
      const images = [];
      if (msg.files && Array.isArray(msg.files)) {
        for (const file of msg.files) {
          // Only process image files
          if (file.mimetype && file.mimetype.startsWith('image/')) {
            images.push({
              url: file.url_private,
              name: file.name,
              mimetype: file.mimetype,
              title: file.title || file.name
            });
          }
        }
      }

      return {
        role: msg.bot_id ? 'assistant' : 'user',
        content: content,
        images: images, // New field for image attachments
        timestamp: msg.ts,
        user: userId,
        username: userInfo.name,
        email: userInfo.email
      };
    });

    // Download all images in parallel
    const messagesWithImages = await Promise.all(
      formattedMessages.map(async (msg) => {
        if (msg.images && msg.images.length > 0) {
          console.log(`Downloading ${msg.images.length} image(s) for message ${msg.timestamp}`);

          const downloadedImages = await Promise.all(
            msg.images.map(async (img) => {
              const base64 = await downloadSlackImage(client, img.url);
              if (base64) {
                console.log(`Successfully downloaded image: ${img.name}`);
              } else {
                console.warn(`Failed to download image: ${img.name}`);
              }
              return {
                ...img,
                base64: base64
              };
            })
          );

          // Only keep images that were successfully downloaded
          const successfulImages = downloadedImages.filter(img => img.base64);

          return {
            ...msg,
            images: successfulImages
          };
        }
        return msg;
      })
    );

    return messagesWithImages;
  } catch (error) {
    console.error('Error fetching thread messages:', error);
    return [];
  }
}

/**
 * Send error message to Slack thread
 * @param {WebClient} client - Slack WebClient instance
 * @param {string} channel - Channel ID
 * @param {string} threadTs - Thread timestamp
 * @param {string} errorMessage - Error message to send
 */
export async function sendErrorToSlack(client, channel, threadTs, errorMessage) {
  try {
    await client.chat.postMessage({
      channel: channel,
      text: `Xin lỗi, đã xảy ra lỗi: ${errorMessage}`,
      thread_ts: threadTs
    });
  } catch (error) {
    console.error('Failed to send error message to Slack:', error);
  }
}
