import { fireEvent, type RenderAPI } from '@testing-library/react-native';

type BlogView = Pick<RenderAPI, 'findByTestId'>;

export const openBlogActions = async (view: BlogView) => {
  const menu = await view.findByTestId('blog-actions-menu');
  if (!menu.props.accessibilityState.expanded) fireEvent.press(menu);
};

export const chooseBlogAction = async (view: BlogView, action = 'blog-edit-toggle') => {
  await openBlogActions(view);
  fireEvent.press(await view.findByTestId(action));
};
