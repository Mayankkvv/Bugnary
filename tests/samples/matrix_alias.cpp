#include <iostream>
#include <vector>
using namespace std;

int choose() { cout << "row "; return 1; }
void edit(vector<int>& line) {
    line[0] += 2;
}
int get(const vector<vector<int>>& grid) {
    return grid[1][0];
}
void update(vector<vector<int>>& table, const vector<vector<int>>& source) {
    table[1][0] = source[0][1];
    edit(table[choose()]);
    table[0][0] += get(source);
}
int solve() {
    vector<vector<int>> board{{1, 4}, {3, 2}};
    update(board, board);
    return board[0][0];
}
int main() {
    int result = solve();
    cout << result << '\n';
}
